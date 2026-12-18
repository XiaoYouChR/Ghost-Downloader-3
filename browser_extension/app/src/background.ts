import type {
  CommandResult,
  MediaPatch,
  PopupState,
  PopupView,
} from "./shared/types";
import type {PopupCommand, PopupEvent, PopupPortMessage} from "./shared/popup-protocol";
import {createDesktopBridge, type DesktopRequest} from "./background/desktop-bridge";
import {createFeatureBridge} from "./background/feature-bridge";
import {createMediaBridge} from "./background/media-bridge";
import {createResourceBridge} from "./background/resource-bridge";
import {
  IS_MEDIA_BUTTON_ENABLED_KEY,
  MIN_TAKE_SIZE_KB_KEY,
  SHOULD_AUTO_SELECT_PORT_KEY,
  SHOULD_TAKE_DOWNLOADS_KEY,
  SHOULD_TAKE_UNKNOWN_SIZE_KEY,
  SKIP_DOMAINS_KEY,
  SKIP_EXTENSIONS_KEY,
} from "./background/constants";
import {
  cancelDownload,
  eraseDownloadFromHistory,
  findTab,
  loadLocalState,
  openActionPopup,
  queryTabs,
} from "./background/chrome-helpers";
import {onResponseStartedExtraInfoSpec, onSendHeadersExtraInfoSpec} from "./shared/browser";
import {toFileExtension, toHost} from "./shared/url";
import {loadBaseIcons, updateIconForTasks} from "./background/icon-progress";
import {withTypeFolder} from "./background/type-folders";

const CAPTURED_REQUEST_TYPES: NonNullable<chrome.webRequest.RequestFilter["types"]> = [
  "main_frame", "sub_frame", "xmlhttprequest", "media", "object", "image", "other",
];
const RESOURCE_PUSH_COALESCE_MS = 120;
const BYPASS_TS_KEY = "bypassTs";
const FFMPEG_ONLINE_URL = "https://ffmpeg.bmmmd.com/";

const popupPorts = new Map<chrome.runtime.Port, PopupView>();
let resourcePushTimer: number | null = null;

let shouldTakeDownloads = true;
let isMediaButtonEnabled = true;
let minTakeSizeKB = 0;
let shouldTakeUnknownSize = true;
let skipExtensions = new Set<string>();
let skipDomains = new Set<string>();
let isBypassKeyHeld = false;
let hasBypassBeenPressed = false;
const ffmpegCache: { tab: number; data: Record<string, unknown>[] } = { tab: 0, data: [] };

function parseExtensions(raw: string): Set<string> {
  const result = new Set<string>();
  for (const part of raw.split(",")) {
    const ext = part.trim().replace(/^\./, "").toLowerCase();
    if (ext) { result.add(ext); }
  }
  return result;
}

function toImageFilename(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const basename = segments.pop() || "";
    if (basename && /\.\w{2,5}$/.test(basename)) {
      const parent = segments.pop();
      return (parent ? `${parent}_${basename}` : basename).slice(0, 160);
    }
  } catch { /* invalid URL */ }
  return "";
}

function hasViewPort(target: PopupView): boolean {
  for (const view of popupPorts.values()) {
    if (view === target) { return true; }
  }
  return false;
}

function sendToPort(port: chrome.runtime.Port, event: PopupEvent): void {
  if (!popupPorts.has(port)) { return; }
  try {
    port.postMessage(event);
  } catch {
    popupPorts.delete(port);
  }
}

function sendToPorts(event: PopupEvent, targetView?: PopupView): void {
  for (const [port, view] of popupPorts) {
    if (!targetView || view === targetView) {
      sendToPort(port, event);
    }
  }
}

function scheduleResourcesSend(): void {
  if (!hasViewPort("resources") || resourcePushTimer !== null) { return; }
  resourcePushTimer = self.setTimeout(() => {
    resourcePushTimer = null;
    void sendResourcesSlice();
  }, RESOURCE_PUSH_COALESCE_MS);
}

async function sendResourcesSlice(targetPort?: chrome.runtime.Port): Promise<void> {
  if (!targetPort && !hasViewPort("resources")) { return; }
  const activeTabId = await resourceBridge.currentTabId();
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  const event: PopupEvent = {
    type: "state",
    patch: {
      tabId: activeTabId,
      ...resourceBridge.buildPopupStateData(activeTabId, activeTab),
    },
    ...(targetPort ? { thumbnails: resourceBridge.thumbnails() } : {}),
  };
  if (targetPort) {
    sendToPort(targetPort, event);
  } else {
    sendToPorts(event, "resources");
  }
}

async function sendActiveTabUpdate(preferredTabId?: number | null): Promise<void> {
  if (popupPorts.size === 0) { return; }
  const activeTabId = await resourceBridge.currentTabId(preferredTabId ?? null);
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  sendToPorts({
    type: "state",
    patch: {
      tabId: activeTabId,
      activePageDomain: toHost(activeTab?.url ?? ""),
      featureStates: featureBridge.createFeatureStateMap(activeTabId),
    },
  });

  if (hasViewPort("resources")) {
    sendToPorts({ type: "state", patch: resourceBridge.buildPopupStateData(activeTabId, activeTab) }, "resources");
  }
  if (hasViewPort("advanced")) {
    mediaBridge.setSubscription(activeTabId, true);
    sendToPorts({ type: "state", patch: await mediaBridge.probe(activeTabId) }, "advanced");
  }
}

async function sendActiveTabUpdateIfCurrent(tabId: number): Promise<void> {
  if (popupPorts.size === 0) { return; }
  if ((await resourceBridge.currentTabId()) === tabId) {
    await sendActiveTabUpdate(tabId);
  }
}

const desktopBridge = createDesktopBridge({
  onStateChanged: (snapshot) => {
    updateIconForTasks(snapshot.tasks);
    void chrome.action?.setBadgeText?.({
      text: snapshot.pendingTaskCount > 0 ? String(snapshot.pendingTaskCount) : "",
    });
    sendToPorts({ type: "state", patch: snapshot });
  },
  onWakeRequested: () => {
    const firstPort = popupPorts.keys().next().value;
    if (!firstPort) { return false; }
    sendToPort(firstPort, { type: "wake" });
    return true;
  },
  onPopupRequested: () => {
    if (popupPorts.size === 0) {
      void openActionPopup();
    }
  },
});
// Every task the extension creates passes here, queued or sent at once.
async function sendDesktopRequest(request: DesktopRequest): Promise<CommandResult> {
  return desktopBridge.request(await withTypeFolder(request));
}
const resourceBridge = createResourceBridge({
  sendDesktopRequest,
  onChanged: scheduleResourcesSend,
  onThumbnailAdded: (id, dataUrl) => {
    sendToPorts({ type: "thumbnail", id, dataUrl }, "resources");
  },
});
const featureBridge = createFeatureBridge();
const mediaBridge = createMediaBridge();

async function injectMediaButton(tabId: number): Promise<void> {
  if (!isMediaButtonEnabled) { return; }
  const tab = await findTab(tabId);
  if (!tab?.url || !/^https?:/i.test(tab.url)) { return; }
  try {
    await chrome.scripting.executeScript({
      files: ["page-media-overlay.js"],
      injectImmediately: false,
      target: { tabId, allFrames: true },
    });
  } catch { /* chrome:// and similar reject injection */ }
}

async function setMediaButtonEnabled(isEnabled: boolean): Promise<void> {
  isMediaButtonEnabled = isEnabled;
  await chrome.storage.local.set({ [IS_MEDIA_BUTTON_ENABLED_KEY]: isEnabled });

  for (const tab of await queryTabs({})) {
    if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) { continue; }
    chrome.tabs.sendMessage(tab.id, { type: "media_button_set_enabled", enabled: isEnabled }, () => {
      const lastError = chrome.runtime.lastError;
      if (isEnabled && lastError && tab.id) {
        void injectMediaButton(tab.id);
      }
    });
  }
}

async function loadPopupState(currentView: PopupView = "tasks"): Promise<PopupState> {
  const activeTabId = await resourceBridge.currentTabId();
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  const mediaPanelState = await mediaBridge.probe(currentView === "advanced" ? activeTabId : null);

  return {
    ...desktopBridge.buildSnapshot(),
    shouldTakeDownloads,
    isMediaButtonEnabled,
    tabId: activeTabId,
    featureStates: featureBridge.createFeatureStateMap(activeTabId),
    ...mediaPanelState,
    ...resourceBridge.buildPopupStateData(activeTabId, activeTab),
  };
}

async function onPopupViewChanged(port: chrome.runtime.Port, view: PopupView): Promise<void> {
  await ready;
  if (!popupPorts.has(port)) { return; }
  const prevView = popupPorts.get(port);
  if (prevView === view) { return; }
  popupPorts.set(port, view);

  if (view === "resources") {
    await sendResourcesSlice(port);
  }
  if (view === "advanced") {
    const activeTabId = await resourceBridge.currentTabId();
    if (popupPorts.get(port) !== "advanced") { return; }
    mediaBridge.setSubscription(activeTabId, true);
    const mediaPanelState = await mediaBridge.probe(activeTabId);
    if (popupPorts.get(port) === "advanced") {
      sendToPort(port, {
        type: "state",
        patch: {
          tabId: activeTabId,
          featureStates: featureBridge.createFeatureStateMap(activeTabId),
          ...mediaPanelState,
        },
      });
    }
  } else if (prevView === "advanced" && !hasViewPort("advanced")) {
    mediaBridge.setSubscription(null, false);
  }
}

async function startBackground(): Promise<void> {
  const localState = await loadLocalState<{
    [SHOULD_TAKE_DOWNLOADS_KEY]: boolean;
    [IS_MEDIA_BUTTON_ENABLED_KEY]: boolean;
    [MIN_TAKE_SIZE_KB_KEY]: number;
    [SHOULD_TAKE_UNKNOWN_SIZE_KEY]: boolean;
    [SKIP_EXTENSIONS_KEY]: string;
    [SKIP_DOMAINS_KEY]: string[];
  }>({
    [SHOULD_TAKE_DOWNLOADS_KEY]: true,
    [IS_MEDIA_BUTTON_ENABLED_KEY]: true,
    [MIN_TAKE_SIZE_KB_KEY]: 0,
    [SHOULD_TAKE_UNKNOWN_SIZE_KEY]: true,
    [SKIP_EXTENSIONS_KEY]: "",
    [SKIP_DOMAINS_KEY]: [],
  });

  shouldTakeDownloads = Boolean(localState[SHOULD_TAKE_DOWNLOADS_KEY] ?? true);
  isMediaButtonEnabled = Boolean(localState[IS_MEDIA_BUTTON_ENABLED_KEY] ?? true);
  minTakeSizeKB = Number(localState[MIN_TAKE_SIZE_KB_KEY]) || 0;
  shouldTakeUnknownSize = Boolean(localState[SHOULD_TAKE_UNKNOWN_SIZE_KEY] ?? true);
  skipExtensions = parseExtensions(String(localState[SKIP_EXTENSIONS_KEY] ?? ""));
  skipDomains = new Set(localState[SKIP_DOMAINS_KEY] ?? []);

  await loadBaseIcons();
  await desktopBridge.load();
  await resourceBridge.load();
  await featureBridge.loadPersistentState();
  void desktopBridge.open();
}

if (chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({
      id: "gd-download",
      title: chrome.i18n.getMessage("downloadWithGhostDownloader"),
      contexts: ["link", "image", "video", "audio"],
    });
    chrome.contextMenus.create({
      id: "gd-save-as",
      title: chrome.i18n.getMessage("saveAsWithGhostDownloader"),
      contexts: ["link", "image", "video", "audio"],
    });
  });

  chrome.contextMenus.onClicked.addListener((info) => {
    void (async () => {
      await ready;
      const url = info.linkUrl || info.srcUrl;
      if (!url) { return; }
      await sendDesktopRequest({
        type: "create_task",
        source: "download",
        draft: info.menuItemId === "gd-save-as",
        title: "",
        payload: {
          url,
          headers: resourceBridge.headersByUrl(url, info.pageUrl ?? ""),
          filename: "",
          size: 0,
          supportsRange: false,
        },
      });
    })().catch(() => {});
  });
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  void ready.then(() => desktopBridge.onAlarm(alarm));
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "HeartBeat") {
    port.postMessage("HeartBeat");
    return;
  }
  if (port.name !== "popup") { return; }

  popupPorts.set(port, "tasks");

  port.onMessage.addListener((message: PopupPortMessage) => {
    if (message?.type === "set_view") {
      void onPopupViewChanged(port, message.view);
    }
  });

  port.onDisconnect.addListener(() => {
    const prevView = popupPorts.get(port);
    popupPorts.delete(port);
    if (prevView === "advanced" && !hasViewPort("advanced")) {
      mediaBridge.setSubscription(null, false);
    }
    if (popupPorts.size === 0) {
      if (resourcePushTimer !== null) {
        clearTimeout(resourcePushTimer);
        resourcePushTimer = null;
      }
      void resourceBridge.closeMediaAccess();
    }
  });

  void (async () => {
    await ready;
    const requestedView = popupPorts.get(port);
    if (!requestedView) { return; }
    const state = await loadPopupState(requestedView);
    const liveView = popupPorts.get(port);
    if (!liveView) { return; }
    let patch: Partial<PopupState> = state;
    if (liveView === "advanced" && requestedView !== "advanced") {
      const { mediaItems: _items, mediaPlaybackState: _playback, ...withoutMedia } = state;
      patch = withoutMedia;
    }
    sendToPort(port, {
      type: "state",
      patch,
      thumbnails: resourceBridge.thumbnails(),
    });
    void desktopBridge.open();
  })();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") { return; }
  if (changes[SHOULD_AUTO_SELECT_PORT_KEY]) {
    const shouldAutoSelect = Boolean(changes[SHOULD_AUTO_SELECT_PORT_KEY].newValue ?? true);
    void ready.then(() => desktopBridge.setAutoSelectPort(shouldAutoSelect));
  }

  const settingsPatch: Partial<PopupState> = {};
  if (changes[SHOULD_TAKE_DOWNLOADS_KEY]) {
    shouldTakeDownloads = Boolean(changes[SHOULD_TAKE_DOWNLOADS_KEY].newValue ?? true);
    settingsPatch.shouldTakeDownloads = shouldTakeDownloads;
  }
  if (changes[IS_MEDIA_BUTTON_ENABLED_KEY]) {
    isMediaButtonEnabled = Boolean(changes[IS_MEDIA_BUTTON_ENABLED_KEY].newValue ?? true);
    settingsPatch.isMediaButtonEnabled = isMediaButtonEnabled;
  }
  if (Object.keys(settingsPatch).length > 0) {
    sendToPorts({ type: "state", patch: settingsPatch });
  }

  if (changes[MIN_TAKE_SIZE_KB_KEY]) {
    minTakeSizeKB = Number(changes[MIN_TAKE_SIZE_KB_KEY].newValue) || 0;
  }
  if (changes[SHOULD_TAKE_UNKNOWN_SIZE_KEY]) {
    shouldTakeUnknownSize = Boolean(changes[SHOULD_TAKE_UNKNOWN_SIZE_KEY].newValue ?? true);
  }
  if (changes[SKIP_EXTENSIONS_KEY]) {
    skipExtensions = parseExtensions(String(changes[SKIP_EXTENSIONS_KEY].newValue ?? ""));
  }
  if (changes[SKIP_DOMAINS_KEY]) {
    skipDomains = new Set((changes[SKIP_DOMAINS_KEY].newValue as string[]) ?? []);
  }
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  void ready.then(async () => {
    const tab = await findTab(activeInfo.tabId);
    const tabUrl = tab?.url || tab?.pendingUrl || "";
    if (tabUrl && /^chrome-extension:|^moz-extension:/i.test(tabUrl)) { return; }
    await resourceBridge.setLastActiveTab(activeInfo.tabId);
    await sendActiveTabUpdate(activeInfo.tabId);
  });
});

chrome.windows?.onFocusChanged?.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) { return; }
  void ready.then(async () => {
    const tabId = await resourceBridge.refreshActiveTabFromBrowser();
    if (tabId != null) {
      await sendActiveTabUpdate(tabId);
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if ((!changeInfo.url && !changeInfo.title) || popupPorts.size === 0) { return; }
  void ready.then(() => sendActiveTabUpdateIfCurrent(tabId));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void ready.then(async () => {
    resourceBridge.clear(tabId, true);
    mediaBridge.clear(tabId);
    featureBridge.onTabRemoved(tabId);
    await sendActiveTabUpdate();
  });
});

chrome.webNavigation.onCommitted.addListener((details) => {
  void ready.then(async () => {
    if (details.frameId === 0) {
      if (details.tabId > 0) { resourceBridge.clear(details.tabId); }
      mediaBridge.clear(details.tabId);
    }
    featureBridge.onNavigationCommitted(details);
    if (details.frameId === 0) {
      await sendActiveTabUpdateIfCurrent(details.tabId);
    }
  });
});

chrome.webNavigation.onCompleted.addListener((details) => {
  if (ffmpegCache.tab && details.tabId === ffmpegCache.tab) {
    self.setTimeout(() => {
      for (const item of ffmpegCache.data) {
        chrome.tabs.sendMessage(details.tabId, item);
      }
      ffmpegCache.data = [];
      ffmpegCache.tab = 0;
    }, 500);
  }
  if (details.frameId === 0 && hasViewPort("advanced")) {
    void ready.then(() => sendActiveTabUpdateIfCurrent(details.tabId));
  }
});

chrome.webRequest.onSendHeaders.addListener(
  (details) => {
    // Preflight and liveness probes share the media URL without carrying playback bytes or Range headers.
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    void ready.then(() => resourceBridge.onRequestHeaders(details));
  },
  { urls: ["<all_urls>"], types: CAPTURED_REQUEST_TYPES },
  onSendHeadersExtraInfoSpec(),
);

chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    void ready.then(() => resourceBridge.onRedirected(details));
  },
  { urls: ["<all_urls>"] },
);

chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    void ready.then(() => resourceBridge.onResponseStarted(details));
  },
  { urls: ["<all_urls>"], types: CAPTURED_REQUEST_TYPES },
  onResponseStartedExtraInfoSpec(),
);

async function shouldBypassDownload(): Promise<boolean> {
  if (isBypassKeyHeld) { return true; }
  if (hasBypassBeenPressed) { return false; }
  try {
    const result = await chrome.storage.session.get(BYPASS_TS_KEY);
    return typeof result[BYPASS_TS_KEY] === "number" && Date.now() - result[BYPASS_TS_KEY] < 2000;
  } catch {
    return false;
  }
}

async function takeBrowserDownload(
  downloadItem: chrome.downloads.DownloadItem,
  suggest?: () => void,
): Promise<void> {
  let isCancelled = false;
  try {
    if (await shouldBypassDownload()) { return; }

    const finalUrl = downloadItem.finalUrl || downloadItem.url;
    await ready;
    if (!shouldTakeDownloads || !/^https?:/i.test(finalUrl)) { return; }

    if (skipDomains.size > 0 && downloadItem.referrer) {
      const referrerDomain = toHost(downloadItem.referrer);
      if (referrerDomain && skipDomains.has(referrerDomain)) { return; }
    }

    if (skipExtensions.size > 0) {
      const filename = downloadItem.filename || new URL(finalUrl).pathname.split("/").pop() || "";
      const ext = toFileExtension(filename);
      if (ext && skipExtensions.has(ext)) { return; }
    }

    if (minTakeSizeKB > 0) {
      const totalBytes = downloadItem.totalBytes ?? -1;
      if (totalBytes < 0 && !shouldTakeUnknownSize) { return; }
      if (totalBytes >= 0 && totalBytes < minTakeSizeKB * 1024) { return; }
    }

    try {
      await cancelDownload(downloadItem.id);
      isCancelled = true;
      await eraseDownloadFromHistory(downloadItem.id);
    } catch { /* Browser finishes the download as fallback if cancel fails */ }
  } finally {
    if (!isCancelled) { suggest?.(); }
  }

  await resourceBridge.routeBrowserDownload(downloadItem);
}

function sendReply(sendResponse: (response?: unknown) => void, response: Promise<unknown>): true {
  void response.then(sendResponse, (error) => {
    sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) });
  });
  return true;
}

if (chrome.downloads?.onDeterminingFilename?.addListener) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    if (downloadItem.byExtensionId) {
      // Work around Chromium crbug 40706258: plain suggest() sends ("", kNone) and
      // overwrites creator_suggested_filename_ because kNone != kUniquify. An invalid
      // relative path with "uniquify" clears filename while skipping the overwrite.
      // See docs/adr/0042-keep-determining-filename-with-invalid-uniquify-bypass.md.
      suggest({ filename: "..", conflictAction: "uniquify" });
      return;
    }
    void takeBrowserDownload(downloadItem, suggest);
    return true;
  });
} else if (chrome.downloads?.onCreated?.addListener) {
  chrome.downloads.onCreated.addListener((downloadItem) => {
    if (downloadItem.byExtensionId) { return; }
    void takeBrowserDownload(downloadItem);
  });
}

async function runPopupCommand(command: PopupCommand): Promise<CommandResult> {
  await ready;
  switch (command.type) {
    case "popup_set_token":
      return desktopBridge.setToken(command.token);
    case "popup_set_server_url":
      return desktopBridge.setServerUrl(command.serverUrl);
    case "popup_refresh_connection":
      return desktopBridge.refresh();
    case "popup_set_take_downloads":
      shouldTakeDownloads = command.enabled;
      await chrome.storage.local.set({ [SHOULD_TAKE_DOWNLOADS_KEY]: shouldTakeDownloads });
      sendToPorts({ type: "state", patch: { shouldTakeDownloads } });
      return { ok: true };
    case "popup_set_media_button":
      await setMediaButtonEnabled(command.enabled);
      sendToPorts({ type: "state", patch: { isMediaButtonEnabled } });
      return { ok: true };
    case "popup_set_media_index": {
      mediaBridge.setIndex(command.tabId, command.index);
      const panel = await mediaBridge.probe(command.tabId);
      sendToPorts({ type: "state", patch: panel }, "advanced");
      return { ok: true, playbackState: panel.mediaPlaybackState };
    }
    case "popup_request_pairing":
      void desktopBridge.requestPair();
      return { ok: true, message: chrome.i18n.getMessage("confirmPairing") };
    case "popup_task_action": {
      const { action, taskIds } = command;
      if (action === "open_when_done") {
        for (const taskId of taskIds) {
          desktopBridge.toggleOpenWhenDone(taskId);
        }
        return { ok: true };
      }
      if (taskIds.length === 0) { return { ok: true }; }
      const results = await Promise.all(
        taskIds.map((taskId) => desktopBridge.request({ type: "task_action", taskId, action })),
      );
      const failedCount = results.filter((r) => !r.ok).length;
      if (failedCount > 0) {
        return {
          ok: false,
          message: action === "remove"
            ? chrome.i18n.getMessage("errorRemoveTasksFailed", [String(failedCount)])
            : (results.find((r) => !r.ok)?.message || chrome.i18n.getMessage("errorTaskActionFailed")),
        };
      }
      return { ok: true };
    }
    case "popup_send_resources":
      return resourceBridge.send(command.ids, {
        mode: command.mode,
        variantUrl: command.variantUrl,
      });
    case "popup_remove_resources": {
      const activeTabId = await resourceBridge.currentTabId();
      const count = resourceBridge.remove({
        ids: command.ids,
        scope: command.scope,
        activeTabId,
        isSentOnly: command.isSentOnly,
      });
      return { ok: true, message: chrome.i18n.getMessage("resourcesRemoved", [String(count)]) };
    }
    case "popup_probe_resource":
      return resourceBridge.probe(command.id, command.patch);
    case "popup_open_media": {
      const ok = await resourceBridge.openMediaAccess(command.ids);
      return ok ? { ok: true } : { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }
    case "popup_close_media":
      await resourceBridge.closeMediaAccess(command.ids);
      return { ok: true };
    case "popup_toggle_feature":
      try {
        const infoMessage = await featureBridge.toggleFeature(command.feature, command.tabId);
        sendToPorts({ type: "state", patch: { featureStates: featureBridge.createFeatureStateMap(command.tabId) } });
        return { ok: true, message: infoMessage };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorFeatureToggleFailed") };
      }
    case "popup_media_action":
      try {
        const playbackState = await mediaBridge.run(command.action, command.value);
        sendToPorts({ type: "state", patch: { mediaPlaybackState: playbackState } }, "advanced");
        return { ok: true, message: "", playbackState };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorMediaActionFailed") };
      }
    case "popup_send_images": {
      for (const image of command.images) {
        const filename = toImageFilename(image.src);
        await sendDesktopRequest({
          type: "create_task",
          source: "download",
          title: filename || image.alt.trim(),
          payload: {
            url: image.src,
            headers: resourceBridge.headersByUrl(image.src, command.pageUrl),
            filename,
            size: 0,
            supportsRange: false,
          },
        });
      }
      return { ok: true, message: chrome.i18n.getMessage("imagesProcessed", [String(command.images.length)]) };
    }
    default:
      return toUnknownCommandResult(command);
  }
}

function toUnknownCommandResult(command: never): CommandResult {
  return { ok: false, message: chrome.i18n.getMessage("errorUnknownCommand", [String((command as { type?: string }).type ?? "")]) };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") { return; }

  if (message.Message === "addMedia" && typeof message.url === "string") {
    void ready.then(() => resourceBridge.addFromPage(sender, {
      url: message.url,
      href: message.href,
      mime: message.mime,
      ext: message.extraExt,
      requestHeaders: message.requestHeaders,
    }));
    sendResponse("ok");
    return true;
  }

  if (message.Message === "popupAddKey" && typeof message.data === "string") {
    const tabId = sender.tab?.id;
    if (tabId) {
      void ready.then(() => resourceBridge.addKey(tabId, message.data));
    }
    return;
  }

  if (message.Message === "catCatchFFmpeg") {
    const data = { ...message, Message: "ffmpeg", tabId: message.tabId ?? sender.tab?.id };
    chrome.tabs.query({ url: FFMPEG_ONLINE_URL + "*" }, (tabs) => {
      if (chrome.runtime.lastError || !tabs?.length) {
        chrome.tabs.create({ url: FFMPEG_ONLINE_URL, active: message.active ?? true }, (tab) => {
          if (chrome.runtime.lastError || !tab) { return; }
          ffmpegCache.tab = tab.id!;
          ffmpegCache.data.push(data);
        });
        return;
      }
      if (tabs[0].status === "complete") {
        chrome.tabs.sendMessage(tabs[0].id!, data);
      } else {
        ffmpegCache.tab = tabs[0].id!;
        ffmpegCache.data.push(data);
      }
    });
    sendResponse("ok");
    return true;
  }

  if (typeof message.type !== "string") { return; }

  if (message.type === "bridge_page_command") {
    void ready.then(() => featureBridge.onBridgeScriptCommand(message.payload, sender)).then(async () => {
      const tabId = sender.tab?.id;
      if (!tabId || popupPorts.size === 0) { return; }
      if ((await resourceBridge.currentTabId()) === tabId) {
        sendToPorts({ type: "state", patch: { featureStates: featureBridge.createFeatureStateMap(tabId) } });
      }
    });
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "page_download_media") {
    return sendReply(sendResponse, ready.then(() => resourceBridge.sendPageMedia(sender, {
      selection: message.selection,
      href: String(message.href ?? ""),
      title: String(message.title ?? ""),
      mediaLabel: typeof message.mediaLabel === "string" ? message.mediaLabel : undefined,
    })));
  }

  if (message.type === "media_metadata" && message.patch && typeof message.patch === "object") {
    const rawPatch = message.patch as MediaPatch;
    const patch: MediaPatch = rawPatch.sessionId
      ? { ...rawPatch, sessionId: `${sender.frameId ?? 0}:${rawPatch.sessionId}` }
      : rawPatch;
    const tracks = Array.isArray(message.tracks) ? message.tracks : [];
    void ready.then(() => resourceBridge.update(sender.tab?.id, tracks, patch));
    return;
  }

  if (message.type === "media_playback_event" && sender.tab?.id) {
    const panel = mediaBridge.onPlaybackEvent(sender.tab.id, message);
    if (panel) {
      sendToPorts({ type: "state", patch: panel }, "advanced");
    }
    return;
  }

  if (message.type === "request_tab_video_resources") {
    const tabId = sender.tab?.id;
    return sendReply(sendResponse, ready.then(() => ({
      urls: tabId ? resourceBridge.videoUrlsByTab(tabId) : [],
    })));
  }

  if (message.type === "bypass_key_state") {
    isBypassKeyHeld = Boolean(message.pressed);
    hasBypassBeenPressed = true;
    if (message.pressed) {
      void chrome.storage.session.set({ [BYPASS_TS_KEY]: Date.now() });
    }
    return;
  }

  if (message.type === "page_media_button_state") {
    return sendReply(sendResponse, ready.then(() => ({ enabled: isMediaButtonEnabled })));
  }

  // popup_ commands are privileged (set token / server URL / merge resources). A page can
  // forward arbitrary runtime messages through cat-catch's content script, so guard by sender
  // URL: only the extension's own popup page may reach the dispatcher.
  if (message.type.startsWith("popup_")) {
    if (!sender.url?.startsWith("chrome-extension://") && !sender.url?.startsWith("moz-extension://")) { return; }
    return sendReply(sendResponse, runPopupCommand(message as PopupCommand));
  }
});

chrome.runtime.onSuspend.addListener(() => {
  void resourceBridge.flush();
});

const ready = startBackground();
