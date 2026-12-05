import {useCallback, useEffect, useMemo, useRef, useState} from "react";

import {hydratePopupResources} from "../models/resource";
import {ADVANCED_FEATURES} from "../shared/constants";
import type {PopupCommand, PopupEvent, PopupPortMessage} from "../shared/popup-protocol";
import type {
  AdvancedFeatureKey,
  CommandResult,
  FeatureStateMap,
  MediaAction,
  PopupState,
  PopupView,
  ResourceScope,
  ScannedImage,
  SendMode,
  TaskAction,
} from "../shared/types";
import type {ToastIntent} from "./components/ToastHost";
import {wakeDesktop} from "./launch-desktop";

const TOAST_TIMEOUT_MS = 2800;

interface CommandOptions {
  busy?: string | string[];
  successMessage?: string;
  toastIntent?: ToastIntent;
  isSilent?: boolean;
  onSuccess?: (result: CommandResult) => void;
}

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

function buildEmptyPopupState(): PopupState {
  const featureStates = {} as FeatureStateMap;
  for (const { key } of ADVANCED_FEATURES) {
    featureStates[key] = false;
  }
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
    featureStates,
    mediaItems: [],
    mediaPlaybackState: {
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
    },
    pendingTaskCount: 0,
  };
}

function sendFullscreenMessage(tabId: number, index: number): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.tabs.get(tabId, (tab) => {
      const tabError = chrome.runtime.lastError;
      if (tabError || typeof tab.index !== "number" || typeof tab.windowId !== "number") {
        reject(new Error(tabError?.message || chrome.i18n.getMessage("errorTargetTabNotFound")));
        return;
      }
      function onActivated(): void {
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
      }
      if (chrome.tabs.highlight) {
        chrome.tabs.highlight({ windowId: tab.windowId, tabs: tab.index }, onActivated);
      } else {
        chrome.tabs.update(tabId, { active: true }, onActivated);
      }
    });
  });
}

export function usePopup(activeView: PopupView) {
  const [state, setState] = useState<PopupState>(buildEmptyPopupState);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [busyCounts, setBusyCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [toastMessage, setToastMessage] = useState("");
  const [toastIntent, setToastIntent] = useState<ToastIntent>("info");

  const toastTimerRef = useRef<number | null>(null);
  const portRef = useRef<chrome.runtime.Port | null>(null);

  const showToast = useCallback((message: string, intent: ToastIntent = "info"): void => {
    setToastMessage(message);
    setToastIntent(intent);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage("");
      toastTimerRef.current = null;
    }, TOAST_TIMEOUT_MS);
  }, []);

  const setBusy = useCallback((keys: readonly string[], isActive: boolean): void => {
    if (keys.length === 0) {
      return;
    }
    setBusyCounts((prev) => {
      const next = new Map(prev);
      const delta = isActive ? 1 : -1;
      for (const key of keys) {
        const count = (next.get(key) ?? 0) + delta;
        if (count > 0) {
          next.set(key, count);
        } else {
          next.delete(key);
        }
      }
      return next;
    });
  }, []);

  const runCommand = useCallback(
    async (command: PopupCommand, fallbackError: string, options: CommandOptions = {}): Promise<boolean> => {
      const keys = typeof options.busy === "string" ? [options.busy] : (options.busy ?? []);
      setBusy(keys, true);
      try {
        const result = await sendRuntimeCommand(command);
        if (!result.ok) {
          showToast(result.message || fallbackError, result.isPartial ? "info" : "error");
          return false;
        }
        options.onSuccess?.(result);
        if (!options.isSilent) {
          const message = result.message || options.successMessage;
          if (message) {
            showToast(message, options.toastIntent ?? "info");
          }
        }
        return true;
      } catch (error) {
        showToast(error instanceof Error ? error.message : fallbackError, "error");
        return false;
      } finally {
        setBusy(keys, false);
      }
    },
    [setBusy, showToast],
  );

  useEffect(() => {
    const port = chrome.runtime.connect({ name: "popup" });
    portRef.current = port;

    function onPortEvent(event: PopupEvent): void {
      if (event.type === "wake") {
        wakeDesktop();
      } else if (event.type === "thumbnail") {
        setThumbnails((prev) => ({ ...prev, [event.id]: event.dataUrl }));
      } else if (event.type === "state") {
        setState((prev) => ({ ...prev, ...event.patch }));
        if (event.thumbnails) {
          setThumbnails(event.thumbnails);
        }
      }
    }

    function onDisconnect(): void {
      if (portRef.current === port) {
        portRef.current = null;
      }
    }

    port.onMessage.addListener(onPortEvent);
    port.onDisconnect.addListener(onDisconnect);

    return () => {
      port.onMessage.removeListener(onPortEvent);
      port.onDisconnect.removeListener(onDisconnect);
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
    try {
      portRef.current?.postMessage({ type: "set_view", view: activeView } satisfies PopupPortMessage);
    } catch {}
  }, [activeView]);

  const currentResources = useMemo(() => hydratePopupResources(state.currentResources), [state.currentResources]);
  const otherResources = useMemo(() => hydratePopupResources(state.otherResources), [state.otherResources]);

  const sendResources = useCallback(
    async (ids: string[], options?: { mode?: SendMode; variantUrl?: string }): Promise<boolean> => {
      const cleanIds = [...new Set(ids.filter(Boolean))];
      if (cleanIds.length === 0) {
        return false;
      }
      const isMerge = options?.mode === "merge";
      let successMessage = chrome.i18n.getMessage("resourceProcessed");
      if (isMerge) {
        successMessage = chrome.i18n.getMessage("resourceSentToDesktop");
      } else if (cleanIds.length > 1) {
        successMessage = chrome.i18n.getMessage("resourcesSentSummary", [String(cleanIds.length)]);
      }
      return runCommand(
        { type: "popup_send_resources", ids: cleanIds, mode: options?.mode, variantUrl: options?.variantUrl },
        chrome.i18n.getMessage(isMerge ? "errorOnlineMergeFailed" : "errorSendResourceFailed"),
        { busy: cleanIds.map((id) => `res:${id}`), successMessage, toastIntent: "success" },
      );
    },
    [runCommand],
  );

  const removeResources = useCallback(
    async (options: { ids?: string[]; scope?: ResourceScope; isSentOnly?: boolean }): Promise<boolean> => {
      const ids = options.ids ? [...new Set(options.ids.filter(Boolean))] : undefined;
      if (ids && ids.length === 0) {
        return true;
      }
      return runCommand(
        {
          type: "popup_remove_resources",
          ...(ids ? { ids } : {}),
          ...(options.scope ? { scope: options.scope } : {}),
          ...(options.isSentOnly ? { isSentOnly: options.isSentOnly } : {}),
        },
        chrome.i18n.getMessage("errorRemoveResourcesFailed"),
        {
          busy: ids?.map((id) => `res:${id}`),
          successMessage: ids ? chrome.i18n.getMessage("resourcesRemoved", [String(ids.length)]) : undefined,
        },
      );
    },
    [runCommand],
  );

  async function sendMediaAction(action: MediaAction, value?: number | boolean): Promise<void> {
    // Fullscreen and PiP need a user-gesture context that SW routing loses.
    if (action === "fullscreen" || action === "pip") {
      const { tabId, mediaIndex: index } = state.mediaPlaybackState;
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
        const fallback = chrome.i18n.getMessage(action === "fullscreen" ? "errorFullscreenFailed" : "errorPipFailed");
        showToast(error instanceof Error ? error.message : fallback, "error");
      }
      return;
    }
    await runCommand(
      { type: "popup_media_action", action, value },
      chrome.i18n.getMessage("errorMediaActionFailed"),
      {
        isSilent: true,
        onSuccess: (result) => {
          if (result.playbackState) {
            setState((prev) => ({ ...prev, mediaPlaybackState: result.playbackState! }));
          }
        },
      },
    );
  }

  async function sendImages(images: ScannedImage[]): Promise<boolean> {
    const [tab] = await new Promise<chrome.tabs.Tab[]>((resolve) => {
      chrome.tabs.query({ active: true, currentWindow: true }, resolve);
    });
    return runCommand(
      { type: "popup_send_images", images, pageUrl: tab?.url ?? "" },
      chrome.i18n.getMessage("errorSendImagesFailed"),
      { busy: "sendImages", successMessage: chrome.i18n.getMessage("imagesSent"), toastIntent: "success" },
    );
  }

  return {
    ...state,
    currentResources,
    otherResources,
    thumbnails,
    toastMessage,
    toastIntent,
    showToast,
    isConnected: state.connectionState === "connected",
    isSavingToken: busyCounts.has("saveToken"),
    isSavingServerUrl: busyCounts.has("saveServerUrl"),
    isRefreshingConnection: busyCounts.has("refreshConnection"),
    isRequestingPairing: busyCounts.has("requestPairing"),
    isUpdatingTakeDownloads: busyCounts.has("takeDownloads"),
    isUpdatingMediaButton: busyCounts.has("mediaButton"),
    saveToken: (value: string) => runCommand(
      { type: "popup_set_token", token: value.trim() },
      chrome.i18n.getMessage("errorSavePairingTokenFailed"),
      { busy: "saveToken", successMessage: chrome.i18n.getMessage("pairingTokenSaved"), toastIntent: "success" },
    ),
    saveServerUrl: (value: string) => runCommand(
      { type: "popup_set_server_url", serverUrl: value },
      chrome.i18n.getMessage("errorSaveServerUrlFailed"),
      { busy: "saveServerUrl", successMessage: chrome.i18n.getMessage("serverUrlSaved"), toastIntent: "success" },
    ),
    refreshConnection: () => runCommand(
      { type: "popup_refresh_connection" },
      chrome.i18n.getMessage("errorReconnectFailed"),
      { busy: "refreshConnection" },
    ),
    requestPairing: () => runCommand(
      { type: "popup_request_pairing" },
      chrome.i18n.getMessage("errorAutoPairingFailed"),
      { busy: "requestPairing", successMessage: chrome.i18n.getMessage("pairingRequestSentConfirmOnDesktop") },
    ),
    setShouldTakeDownloads: (enabled: boolean) => runCommand(
      { type: "popup_set_take_downloads", enabled },
      chrome.i18n.getMessage("errorUpdateTakeDownloadsFailed"),
      { busy: "takeDownloads", isSilent: true },
    ),
    setMediaButtonEnabled: (enabled: boolean) => runCommand(
      { type: "popup_set_media_button", enabled },
      chrome.i18n.getMessage("errorUpdateMediaButtonFailed"),
      { busy: "mediaButton", isSilent: true },
    ),
    sendTaskAction: (taskId: string, action: TaskAction) => runCommand(
      { type: "popup_task_action", taskIds: [taskId], action },
      chrome.i18n.getMessage("errorTaskActionFailed"),
      { busy: `task:${taskId}`, isSilent: true },
    ),
    removeTasks: async (taskIds: string[]) => (taskIds.length === 0 ? true : runCommand(
      { type: "popup_task_action", taskIds, action: "remove" },
      chrome.i18n.getMessage("errorRemoveTasksFailed", [String(taskIds.length)]),
      { busy: taskIds.map((id) => `task:${id}`), isSilent: true },
    )),
    sendResources,
    removeResources,
    toggleFeature: async (feature: AdvancedFeatureKey) => {
      if (state.tabId == null) {
        showToast(chrome.i18n.getMessage("errorNoActiveTab"), "error");
        return false;
      }
      return runCommand(
        { type: "popup_toggle_feature", feature, tabId: state.tabId },
        chrome.i18n.getMessage("errorFeatureToggleFailed"),
        { busy: `feat:${feature}`, successMessage: chrome.i18n.getMessage("featureStateUpdated"), toastIntent: "success" },
      );
    },
    setMediaIndex: async (index: number) => {
      const tabId = state.mediaPlaybackState.tabId;
      if (!tabId) {
        return false;
      }
      return runCommand(
        { type: "popup_set_media_index", tabId, index },
        chrome.i18n.getMessage("errorSwitchMediaFailed"),
        { isSilent: true },
      );
    },
    sendMediaAction,
    sendImages,
    isTaskBusy: (taskId: string) => busyCounts.has(`task:${taskId}`),
    isResourceBusy: (resourceId: string) => busyCounts.has(`res:${resourceId}`),
    isFeatureBusy: (featureKey: AdvancedFeatureKey) => busyCounts.has(`feat:${featureKey}`),
  };
}
