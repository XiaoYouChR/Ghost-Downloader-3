import type {Dispatch, SetStateAction} from "react";
import {useCallback, useEffect, useRef, useState} from "react";

import {ADVANCED_FEATURES} from "../shared/constants";
import type {PopupCommand, PopupEvent, PopupPortMessage} from "../shared/popup-protocol";
import type {
  AdvancedFeatureKey,
  CommandResult,
  FeatureStateMap,
  MediaAction,
  MediaPlaybackState,
  PopupState,
  PopupView,
  ScannedImage,
  TaskAction,
} from "../shared/types";
import type {ToastIntent} from "./components/ToastHost";
import {wakeDesktop} from "./launch-desktop";

const TOAST_TIMEOUT_MS = 2800;

function sendRuntimeCommand(command: PopupCommand): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(command, (response: CommandResult) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      if (response == null) {
        reject(new Error(chrome.i18n.getMessage("errorBackgroundNotReady")));
        return;
      }
      resolve(response);
    });
  });
}

async function sendActionCommand(command: PopupCommand, fallback: string): Promise<CommandResult> {
  const result = await sendRuntimeCommand(command);
  if (!result.ok) {
    throw new Error(result.message || fallback);
  }
  return result;
}

function emptyFeatureStates(): FeatureStateMap {
  const state = {} as FeatureStateMap;
  for (const { key } of ADVANCED_FEATURES) {
    state[key] = false;
  }
  return state;
}

function emptyMediaState(): MediaPlaybackState {
  return {
    isAvailable: false,
    message: "",
    tabId: null,
    mediaIndex: -1,
    currentTime: 0,
    duration: 0,
    progress: 0,
    volume: 1,
    isPaused: true,
    shouldLoop: false,
    isMuted: false,
    speed: 1,
  };
}

function emptyPopupState(): PopupState {
  return {
    connectionState: "missing_token",
    connectionMessage: chrome.i18n.getMessage("awaitingPairing"),
    desktopVersion: "",
    token: "",
    serverUrl: "",
    shouldTakeDownloads: true,
    isMediaButtonEnabled: true,
    tasks: [],
    resourceState: "restoring",
    currentResources: [],
    otherResources: [],
    tabId: null,
    activePageDomain: "",
    featureStates: emptyFeatureStates(),
    mediaItems: [],
    mediaPlaybackState: emptyMediaState(),
    pendingTaskCount: 0,
  };
}

function updateBusyState<T>(
  setter: Dispatch<SetStateAction<ReadonlySet<T>>>,
  value: T,
  active: boolean,
) {
  setter((current) => {
    const next = new Set(current);
    if (active) {
      next.add(value);
    } else {
      next.delete(value);
    }
    return next;
  });
}

function errorMessageOr(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

async function sendFullscreenMessage(tabId: number, index: number) {
  return new Promise<void>((resolve, reject) => {
    chrome.tabs.get(tabId, (tab) => {
      const tabError = chrome.runtime.lastError;
      if (tabError || typeof tab.index !== "number" || typeof tab.windowId !== "number") {
        reject(new Error(tabError?.message || chrome.i18n.getMessage("errorTargetTabNotFound")));
        return;
      }

      const onActivated = () => {
        const activateError = chrome.runtime.lastError;
        if (activateError) {
          reject(new Error(activateError.message));
          return;
        }

        chrome.tabs.sendMessage(tabId, { Message: "fullScreen", index }, () => {
          void chrome.runtime.lastError;
          window.close();
        });
        resolve();
      };

      if (chrome.tabs.highlight) {
        chrome.tabs.highlight({ windowId: tab.windowId, tabs: tab.index }, onActivated);
      } else {
        chrome.tabs.update(tabId, { active: true }, onActivated);
      }
    });
  });
}

export function usePopupBridge(activeView: PopupView) {
  const [payload, setPayload] = useState<PopupState>(emptyPopupState);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [busyTaskIds, setBusyTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busyResourceIds, setBusyResourceIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busyFeatureKeys, setBusyFeatureKeys] = useState<ReadonlySet<AdvancedFeatureKey>>(() => new Set());
  const [toastMessage, setToastMessage] = useState("");
  const [toastIntent, setToastIntent] = useState<ToastIntent>("info");
  const [isSavingToken, setIsSavingToken] = useState(false);
  const [isSavingServerUrl, setIsSavingServerUrl] = useState(false);
  const [isRefreshingConnection, setIsRefreshingConnection] = useState(false);
  const [isRequestingPairing, setIsRequestingPairing] = useState(false);
  const [isUpdatingTakeDownloads, setIsUpdatingTakeDownloads] = useState(false);
  const [isUpdatingMediaButton, setIsUpdatingMediaButton] = useState(false);

  const mountedRef = useRef(true);
  const toastTimerRef = useRef<number | null>(null);
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const activeViewRef = useRef(activeView);
  const connectionStateRef = useRef(payload.connectionState);
  const hasCheckedInitialWakeRef = useRef(false);

  connectionStateRef.current = payload.connectionState;

  const showToast = useCallback((message: string, intent: ToastIntent = "info") => {
    if (!mountedRef.current) {
      return;
    }
    setToastMessage(message);
    setToastIntent(intent);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) {
        return;
      }
      setToastMessage("");
      toastTimerRef.current = null;
    }, TOAST_TIMEOUT_MS);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const port = chrome.runtime.connect({ name: "popup" });
    portRef.current = port;

    const handleEvent = (event: PopupEvent) => {
      if (!mountedRef.current) {
        return;
      }
      if (event.type === "thumbnail") {
        setThumbnails((prev) => ({ ...prev, [event.id]: event.dataUrl }));
        return;
      }
      if (event.type === "state") {
        setPayload((prev) => ({ ...prev, ...event.patch }));
        if (event.thumbnails) {
          setThumbnails(event.thumbnails);
        }
        if (!hasCheckedInitialWakeRef.current && event.patch.connectionState !== undefined) {
          hasCheckedInitialWakeRef.current = true;
          if (event.patch.connectionState === "disconnected" && (event.patch.pendingTaskCount ?? 0) > 0) {
            wakeDesktop();
          }
        }
      }
    };

    const handleDisconnect = () => {
      if (portRef.current === port) {
        portRef.current = null;
      }
    };

    port.onMessage.addListener(handleEvent);
    port.onDisconnect.addListener(handleDisconnect);
    try {
      port.postMessage({ type: "set_view", view: activeViewRef.current } satisfies PopupPortMessage);
    } catch {
      // Port disconnected immediately.
    }

    return () => {
      mountedRef.current = false;
      port.onMessage.removeListener(handleEvent);
      port.onDisconnect.removeListener(handleDisconnect);
      port.disconnect();
      if (portRef.current === port) {
        portRef.current = null;
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    activeViewRef.current = activeView;
    const port = portRef.current;
    if (!port) {
      return;
    }
    try {
      port.postMessage({ type: "set_view", view: activeView } satisfies PopupPortMessage);
    } catch {
      // Ignore post to disconnected port.
    }
  }, [activeView]);

  const setBusyFeature = useCallback((feature: AdvancedFeatureKey, active: boolean) => {
    updateBusyState(setBusyFeatureKeys, feature, active);
  }, []);

  const saveToken = useCallback(
    async (value: string) => {
      setIsSavingToken(true);
      try {
        const result = await sendActionCommand(
          { type: "popup_set_token", token: value.trim() },
          chrome.i18n.getMessage("errorSavePairingTokenFailed"),
        );
        showToast(result.message || chrome.i18n.getMessage("pairingTokenSaved"), "success");
        return true;
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorSavePairingTokenFailed")), "error");
        return false;
      } finally {
        if (mountedRef.current) {
          setIsSavingToken(false);
        }
      }
    },
    [showToast],
  );

  const saveServerUrl = useCallback(
    async (value: string) => {
      setIsSavingServerUrl(true);
      try {
        const result = await sendActionCommand(
          { type: "popup_set_server_url", serverUrl: value },
          chrome.i18n.getMessage("errorSaveServerUrlFailed"),
        );
        showToast(result.message || chrome.i18n.getMessage("serverUrlSaved"), "success");
        return true;
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorSaveServerUrlFailed")), "error");
        return false;
      } finally {
        if (mountedRef.current) {
          setIsSavingServerUrl(false);
        }
      }
    },
    [showToast],
  );

  const refreshConnection = useCallback(async () => {
    setIsRefreshingConnection(true);
    try {
      const result = await sendActionCommand(
        { type: "popup_refresh_connection" },
        chrome.i18n.getMessage("errorReconnectFailed"),
      );
      if (result.message) {
        showToast(result.message, "info");
      }
      return true;
    } catch (error) {
      showToast(errorMessageOr(error, chrome.i18n.getMessage("errorReconnectFailed")), "error");
      return false;
    } finally {
      if (mountedRef.current) {
        setIsRefreshingConnection(false);
      }
    }
  }, [showToast]);

  const requestPairing = useCallback(async () => {
    setIsRequestingPairing(true);
    try {
      const result = await sendActionCommand(
        { type: "popup_request_pairing" },
        chrome.i18n.getMessage("errorAutoPairingFailed"),
      );
      showToast(result.message || chrome.i18n.getMessage("pairingRequestSentConfirmOnDesktop"));
      return true;
    } catch (error) {
      showToast(errorMessageOr(error, chrome.i18n.getMessage("errorAutoPairingFailed")), "error");
      return false;
    } finally {
      if (mountedRef.current) {
        setIsRequestingPairing(false);
      }
    }
  }, [showToast]);

  const setShouldTakeDownloads = useCallback(
    async (enabled: boolean) => {
      setIsUpdatingTakeDownloads(true);
      try {
        await sendActionCommand(
          { type: "popup_set_take_downloads", enabled },
          chrome.i18n.getMessage("errorUpdateTakeDownloadsFailed"),
        );
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorUpdateTakeDownloadsFailed")), "error");
      } finally {
        if (mountedRef.current) {
          setIsUpdatingTakeDownloads(false);
        }
      }
    },
    [showToast],
  );

  const setMediaButtonEnabled = useCallback(
    async (enabled: boolean) => {
      setIsUpdatingMediaButton(true);
      try {
        await sendActionCommand(
          { type: "popup_set_media_button", enabled },
          chrome.i18n.getMessage("errorUpdateMediaButtonFailed"),
        );
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorUpdateMediaButtonFailed")), "error");
      } finally {
        if (mountedRef.current) {
          setIsUpdatingMediaButton(false);
        }
      }
    },
    [showToast],
  );

  const sendTaskAction = useCallback(
    async (taskId: string, action: TaskAction) => {
      updateBusyState(setBusyTaskIds, taskId, true);
      try {
        await sendActionCommand(
          { type: "popup_task_action", taskId, action },
          chrome.i18n.getMessage("errorTaskActionFailed"),
        );
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorTaskActionFailed")), "error");
      } finally {
        updateBusyState(setBusyTaskIds, taskId, false);
      }
    },
    [showToast],
  );

  const removeTasks = useCallback(
    async (taskIds: string[]) => {
      for (const taskId of taskIds) {
        updateBusyState(setBusyTaskIds, taskId, true);
      }
      const results = await Promise.allSettled(taskIds.map(async (taskId) => {
        try {
          await sendActionCommand(
            { type: "popup_task_action", taskId, action: "remove" },
            chrome.i18n.getMessage("errorTaskActionFailed"),
          );
        } finally {
          updateBusyState(setBusyTaskIds, taskId, false);
        }
      }));
      const failedCount = results.filter((result) => result.status === "rejected").length;
      if (failedCount > 0) {
        showToast(chrome.i18n.getMessage("errorRemoveTasksFailed", [String(failedCount)]), "error");
      }
    },
    [showToast],
  );

  const sendResource = useCallback(
    async (resourceId: string, variantUrl?: string) => {
      updateBusyState(setBusyResourceIds, resourceId, true);
      try {
        const result = await sendActionCommand(
          { type: "popup_send_resource", resourceId, variantUrl },
          chrome.i18n.getMessage("errorSendResourceFailed"),
        );
        if (connectionStateRef.current === "disconnected") {
          wakeDesktop();
        }
        showToast(result.message || chrome.i18n.getMessage("resourceProcessed"), "success");
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorSendResourceFailed")), "error");
      } finally {
        updateBusyState(setBusyResourceIds, resourceId, false);
      }
    },
    [showToast],
  );

  const sendResources = useCallback(
    async (resourceIds: string[]) => {
      const ids = [...new Set(resourceIds.filter(Boolean))];
      if (ids.length === 0) {
        return false;
      }
      for (const resourceId of ids) {
        updateBusyState(setBusyResourceIds, resourceId, true);
      }
      const results = await Promise.allSettled(ids.map(async (resourceId) => {
        try {
          await sendActionCommand(
            { type: "popup_send_resource", resourceId },
            chrome.i18n.getMessage("errorSendResourceFailed"),
          );
        } finally {
          updateBusyState(setBusyResourceIds, resourceId, false);
        }
      }));
      const failedCount = results.filter((r) => r.status === "rejected").length;
      const okCount = ids.length - failedCount;
      if (okCount > 0 && connectionStateRef.current === "disconnected") {
        wakeDesktop();
      }
      if (failedCount === 0) {
        showToast(chrome.i18n.getMessage("resourcesSentSummary", [String(okCount)]), "success");
      } else if (okCount === 0) {
        showToast(chrome.i18n.getMessage("errorSendResourcesFailed", [String(failedCount)]), "error");
      } else {
        showToast(chrome.i18n.getMessage("resourcesSentPartial", [String(okCount), String(failedCount)]), "info");
      }
      return failedCount === 0;
    },
    [showToast],
  );

  const mergeResources = useCallback(
    async (resourceIds: string[]) => {
      const ids = [...new Set(resourceIds.map((value) => String(value || "")).filter(Boolean))];
      ids.forEach((resourceId) => updateBusyState(setBusyResourceIds, resourceId, true));
      try {
        const result = await sendActionCommand(
          { type: "popup_merge_resources", resourceIds: ids },
          chrome.i18n.getMessage("errorOnlineMergeFailed"),
        );
        if (connectionStateRef.current === "disconnected") {
          wakeDesktop();
        }
        showToast(result.message || chrome.i18n.getMessage("resourceSentToDesktop"), "success");
        return true;
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorOnlineMergeFailed")), "error");
        return false;
      } finally {
        ids.forEach((resourceId) => updateBusyState(setBusyResourceIds, resourceId, false));
      }
    },
    [showToast],
  );

  const removeResources = useCallback(
    async (resourceIds: string[]) => {
      const ids = [...new Set(resourceIds.filter(Boolean))];
      if (ids.length === 0) {
        return true;
      }
      ids.forEach((resourceId) => updateBusyState(setBusyResourceIds, resourceId, true));
      try {
        const result = await sendActionCommand(
          { type: "popup_remove_resources", resourceIds: ids },
          chrome.i18n.getMessage("errorRemoveResourcesFailed"),
        );
        showToast(result.message || chrome.i18n.getMessage("resourcesRemoved", [String(ids.length)]), "info");
        return true;
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorRemoveResourcesFailed")), "error");
        return false;
      } finally {
        ids.forEach((resourceId) => updateBusyState(setBusyResourceIds, resourceId, false));
      }
    },
    [showToast],
  );

  const toggleFeature = useCallback(
    async (feature: AdvancedFeatureKey) => {
      const tabId = payload.tabId;
      if (tabId == null) {
        showToast(chrome.i18n.getMessage("errorNoActiveTab"), "error");
        return;
      }
      setBusyFeature(feature, true);
      try {
        const result = await sendActionCommand(
          { type: "popup_toggle_feature", feature, tabId },
          chrome.i18n.getMessage("errorFeatureToggleFailed"),
        );
        showToast(result.message || chrome.i18n.getMessage("featureStateUpdated"), "success");
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorFeatureToggleFailed")), "error");
      } finally {
        setBusyFeature(feature, false);
      }
    },
    [payload.tabId, setBusyFeature, showToast],
  );

  const setMediaIndex = useCallback(
    async (index: number) => {
      const tabId = payload.mediaPlaybackState.tabId;
      if (!tabId) {
        return;
      }
      try {
        await sendActionCommand(
          { type: "popup_set_media_index", tabId, index },
          chrome.i18n.getMessage("errorSwitchMediaFailed"),
        );
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorSwitchMediaFailed")), "error");
      }
    },
    [payload.mediaPlaybackState.tabId, showToast],
  );

  const sendMediaAction = useCallback(
    async (action: MediaAction, value?: number | boolean) => {
      // Fullscreen and PiP need a user-gesture context that SW routing loses.
      if (action === "fullscreen" || action === "pip") {
        const tabId = payload.mediaPlaybackState.tabId;
        const index = payload.mediaPlaybackState.mediaIndex;
        if (!tabId || index < 0) {
          showToast(chrome.i18n.getMessage("errorNoControllableMedia"), "error");
          return;
        }
        try {
          if (action === "fullscreen") {
            await sendFullscreenMessage(tabId, index);
          } else {
            chrome.tabs.sendMessage(tabId, { Message: "pip", index });
          }
        } catch (error) {
          showToast(
            errorMessageOr(
              error,
              action === "fullscreen"
                ? chrome.i18n.getMessage("errorFullscreenFailed")
                : chrome.i18n.getMessage("errorPipFailed"),
            ),
            "error",
          );
        }
        return;
      }

      try {
        const result = await sendActionCommand(
          { type: "popup_media_action", action, value },
          chrome.i18n.getMessage("errorMediaActionFailed"),
        );
        if (result.playbackState && mountedRef.current) {
          setPayload((prev) => ({ ...prev, mediaPlaybackState: result.playbackState! }));
        }
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorMediaActionFailed")), "error");
      }
    },
    [payload.mediaPlaybackState.tabId, payload.mediaPlaybackState.mediaIndex, showToast],
  );

  const sendImages = useCallback(
    async (images: ScannedImage[]) => {
      try {
        const [tab] = await new Promise<chrome.tabs.Tab[]>((resolve) => {
          chrome.tabs.query({ active: true, currentWindow: true }, resolve);
        });
        const pageUrl = tab?.url ?? "";
        const result = await sendActionCommand(
          { type: "popup_send_images", images, pageUrl },
          chrome.i18n.getMessage("errorSendImagesFailed"),
        );
        if (connectionStateRef.current === "disconnected") {
          wakeDesktop();
        }
        showToast(result.message || chrome.i18n.getMessage("imagesSent"), "success");
        return true;
      } catch (error) {
        showToast(errorMessageOr(error, chrome.i18n.getMessage("errorSendImagesFailed")), "error");
        return false;
      }
    },
    [showToast],
  );

  const isTaskBusy = useCallback((taskId: string) => busyTaskIds.has(taskId), [busyTaskIds]);
  const isResourceBusy = useCallback((resourceId: string) => busyResourceIds.has(resourceId), [busyResourceIds]);
  const isFeatureBusy = useCallback((featureKey: AdvancedFeatureKey) => busyFeatureKeys.has(featureKey), [busyFeatureKeys]);

  return {
    ...payload,
    thumbnails,
    toastMessage,
    toastIntent,
    showToast,
    isConnected: payload.connectionState === "connected",
    isSavingToken,
    isSavingServerUrl,
    isRefreshingConnection,
    isRequestingPairing,
    isUpdatingTakeDownloads,
    isUpdatingMediaButton,
    saveToken,
    saveServerUrl,
    refreshConnection,
    requestPairing,
    setShouldTakeDownloads,
    setMediaButtonEnabled,
    sendTaskAction,
    removeTasks,
    sendResource,
    sendResources,
    mergeResources,
    removeResources,
    toggleFeature,
    setMediaIndex,
    sendMediaAction,
    sendImages,
    isTaskBusy,
    isResourceBusy,
    isFeatureBusy,
  };
}
