import type {
  CommandResult,
  PopupState,
  PopupView,
  TaskSummary,
  TrackComposition,
} from "./shared/types";
import type {PopupCommand, PopupEvent, PopupPortMessage} from "./shared/popup-protocol";
import {createDesktopBridge} from "./background/desktop-bridge";
import {createFeatureBridge} from "./background/feature-bridge";
import {createMediaBridge} from "./background/media-bridge";
import {createResourceBridge} from "./background/resource-bridge";
import {
  IS_MEDIA_BUTTON_ENABLED_KEY,
  MIN_TAKE_SIZE_KB_KEY,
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
import {domainFromUrl} from "./shared/utils";
import {loadBaseIcons, updateIconForTasks} from "./background/icon-progress";
import {enqueue, flush, pendingCount} from "./background/task-queue";

const CAPTURED_REQUEST_TYPES: NonNullable<chrome.webRequest.RequestFilter["types"]> = [
  "main_frame",
  "sub_frame",
  "xmlhttprequest",
  "media",
  "object",
  "image",
  "other",
];
const RESOURCE_PUSH_COALESCE_MS = 120;

const popupPorts = new Map<chrome.runtime.Port, PopupView>();
let resourcePushTimer: number | null = null;

function parseExtensions(raw: string): Set<string> {
  const result = new Set<string>();
  for (const part of raw.split(",")) {
    const ext = part.trim().replace(/^\./, "").toLowerCase();
    if (ext) { result.add(ext); }
  }
  return result;
}

function hasViewPort(target: PopupView): boolean {
  for (const view of popupPorts.values()) {
    if (view === target) {
      return true;
    }
  }
  return false;
}

function postToPort(port: chrome.runtime.Port, event: PopupEvent): void {
  if (!popupPorts.has(port)) {
    return;
  }
  try {
    port.postMessage(event);
  } catch {
    popupPorts.delete(port);
  }
}

function pushToPorts(event: PopupEvent, filter?: (view: PopupView) => boolean): void {
  for (const [port, view] of popupPorts) {
    if (filter && !filter(view)) {
      continue;
    }
    postToPort(port, event);
  }
}

function withOpenWhenDone(tasks: TaskSummary[]): TaskSummary[] {
  return tasks.map((task) => ({ ...task, shouldOpenWhenDone: openWhenDoneIds.has(task.taskId) }));
}

async function pushDesktopPatch(): Promise<void> {
  if (popupPorts.size === 0) {
    return;
  }
  const desktop = desktopBridge.buildSnapshot();
  pushToPorts({
    type: "state",
    patch: {
      connectionState: desktop.connectionState,
      connectionMessage: desktop.connectionMessage,
      desktopVersion: desktop.desktopVersion,
      token: desktop.token,
      serverUrl: desktop.serverUrl,
      tasks: withOpenWhenDone(desktop.tasks),
      pendingTaskCount: await pendingCount(),
    },
  });
}

function scheduleResourcesPush(): void {
  if (!hasViewPort("resources") || resourcePushTimer !== null) {
    return;
  }
  resourcePushTimer = self.setTimeout(() => {
    resourcePushTimer = null;
    void pushResourcesSlice();
  }, RESOURCE_PUSH_COALESCE_MS);
}

async function pushResourcesSlice(targetPort?: chrome.runtime.Port): Promise<void> {
  if (!targetPort && !hasViewPort("resources")) {
    return;
  }
  const activeTabId = await resourceBridge.currentTabId();
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  const event: PopupEvent = {
    type: "state",
    patch: {
      tabId: activeTabId,
      ...resourceBridge.buildPopupStateData(activeTabId, activeTab),
    },
    ...(targetPort ? { thumbnails: resourceBridge.thumbnailSnapshot() } : {}),
  };
  if (targetPort) {
    postToPort(targetPort, event);
    return;
  }
  pushToPorts(event, (view) => view === "resources");
}

async function pushActiveTabUpdate(preferredTabId?: number | null): Promise<void> {
  if (popupPorts.size === 0) {
    return;
  }
  const activeTabId = await resourceBridge.currentTabId(preferredTabId ?? null);
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  pushToPorts({
    type: "state",
    patch: {
      tabId: activeTabId,
      activePageDomain: domainFromUrl(activeTab?.url ?? ""),
      featureStates: featureBridge.createFeatureStateMap(activeTabId),
    },
  });

  if (hasViewPort("resources")) {
    pushToPorts(
      { type: "state", patch: resourceBridge.buildPopupStateData(activeTabId, activeTab) },
      (view) => view === "resources",
    );
  }
  if (hasViewPort("advanced")) {
    mediaBridge.setSubscription(activeTabId, true);
    const mediaPanelState = await mediaBridge.buildPanelState(activeTabId);
    pushToPorts(
      {
        type: "state",
        patch: {
          mediaItems: mediaPanelState.mediaItems,
          mediaPlaybackState: mediaPanelState.playbackState,
        },
      },
      (view) => view === "advanced",
    );
  }
}

async function syncPendingBadge(count?: number): Promise<void> {
  const total = count ?? await pendingCount();
  void chrome.action.setBadgeText({ text: total > 0 ? String(total) : "" });
}

async function flushQueue(): Promise<void> {
  const results = await flush(async (payload) => {
    const result = await desktopBridge.sendRequest(payload);
    if (result.ok && result.isDrafted && result.taskId) {
      pendingDraftedTaskIds.add(result.taskId);
    }
    return result;
  });
  const remaining = await pendingCount();
  await syncPendingBadge(remaining);
  pushToPorts({ type: "state", patch: { pendingTaskCount: remaining } });
  if (!results.some((result) => result.ok && result.isDrafted) && results.some((result) => result.ok)) {
    void openActionPopup();
  }
}

async function sendTaskOrEnqueue(payload: Record<string, unknown>): Promise<CommandResult> {
  if (!desktopBridge.isReady() && (await pendingCount()) === 0) {
    await desktopBridge.connect();
  }
  if (desktopBridge.isReady()) {
    try {
      return await desktopBridge.sendRequest(payload);
    } catch (error) {
      if (desktopBridge.isReady()) {
        throw error;
      }
    }
  }
  const count = await enqueue(payload);
  void syncPendingBadge(count);
  pushToPorts({ type: "state", patch: { pendingTaskCount: count } });
  desktopBridge.scheduleReconnect();
  return { ok: true, message: chrome.i18n.getMessage("taskQueued") };
}

const openWhenDoneIds = new Set<string>();
const pendingDraftedTaskIds = new Set<string>();

function onTaskSent(result: CommandResult): void {
  if (!result.ok) {
    return;
  }
  // Drafted tasks bring up the desktop confirmation window; wait for them to appear in task_snapshot.
  if (result.isDrafted) {
    if (result.taskId) {
      pendingDraftedTaskIds.add(result.taskId);
    }
    return;
  }
  void openActionPopup();
}

function onTaskSnapshotChanged(tasks: TaskSummary[]): void {
  updateIconForTasks(tasks);
  let hasConfirmedDraft = false;
  for (const task of tasks) {
    if (pendingDraftedTaskIds.delete(task.taskId)) {
      hasConfirmedDraft = true;
    }
    if (task.status === "completed" && openWhenDoneIds.delete(task.taskId)) {
      void desktopBridge.sendRequest({
        type: "task_action",
        taskId: task.taskId,
        action: "open_file",
      });
    }
  }
  pushToPorts({ type: "state", patch: { tasks: withOpenWhenDone(tasks) } });
  if (hasConfirmedDraft) {
    void openActionPopup();
  }
}

const desktopBridge = createDesktopBridge({
  onTaskSnapshotChanged,
  onStateChanged: () => void pushDesktopPatch(),
  onConnected: () => void flushQueue(),
  hasPendingTasks: async () => (await pendingCount()) > 0,
});
const resourceBridge = createResourceBridge({
  sendDesktopRequest: sendTaskOrEnqueue,
  onResourcesChanged: scheduleResourcesPush,
  onThumbnailAdded: (id, dataUrl) => {
    pushToPorts({ type: "thumbnail", id, dataUrl }, (view) => view === "resources");
  },
});
const featureBridge = createFeatureBridge();
const mediaBridge = createMediaBridge();

let shouldTakeDownloads = true;
let isMediaButtonEnabled = true;
let minTakeSizeKB = 0;
let shouldTakeUnknownSize = true;
let skipExtensions: Set<string> = new Set();
let skipDomains: Set<string> = new Set();

function toImageFilename(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const basename = segments.pop() || "";
    if (basename && /\.\w{2,5}$/.test(basename)) {
      const parent = segments.pop();
      const name = parent ? `${parent}_${basename}` : basename;
      return name.slice(0, 160);
    }
  } catch { /* invalid URL */ }
  return "";
}

async function injectMediaButton(tabId: number) {
  if (!isMediaButtonEnabled) {
    return;
  }
  const tab = await findTab(tabId);
  if (!tab?.url || !/^https?:/i.test(tab.url)) {
    return;
  }

  try {
    await chrome.scripting.executeScript({
      files: ["page-media-overlay.js"],
      injectImmediately: false,
      target: { tabId, allFrames: true },
    });
  } catch {
    // chrome:// and similar reject injection.
  }
}

async function setMediaButtonEnabled(enabled: boolean) {
  isMediaButtonEnabled = enabled;
  await chrome.storage.local.set({ [IS_MEDIA_BUTTON_ENABLED_KEY]: enabled });

  const tabs = await queryTabs({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) {
      continue;
    }
    chrome.tabs.sendMessage(tab.id, {
      type: "media_button_set_enabled",
      enabled,
    }, () => {
      const lastError = chrome.runtime.lastError;
      if (enabled && lastError && tab.id) {
        void injectMediaButton(tab.id);
      }
    });
  }
}

async function buildPopupState(options: {
  preferredTabId?: number | null;
  currentView?: PopupView;
} = {}): Promise<PopupState> {
  const activeTabId = await resourceBridge.currentTabId(options.preferredTabId ?? null);
  const activeTab = activeTabId != null ? await findTab(activeTabId) : null;
  const desktopState = desktopBridge.buildSnapshot();
  const resourceState = resourceBridge.buildPopupStateData(activeTabId, activeTab);
  const mediaPanelState = await mediaBridge.buildPanelState(
    options.currentView === "advanced" ? activeTabId : null,
  );

  return {
    connectionState: desktopState.connectionState,
    connectionMessage: desktopState.connectionMessage,
    desktopVersion: desktopState.desktopVersion,
    token: desktopState.token,
    serverUrl: desktopState.serverUrl,
    shouldTakeDownloads,
    isMediaButtonEnabled,
    tasks: withOpenWhenDone(desktopState.tasks),
    tabId: activeTabId,
    featureStates: featureBridge.createFeatureStateMap(activeTabId),
    mediaItems: mediaPanelState.mediaItems,
    mediaPlaybackState: mediaPanelState.playbackState,
    pendingTaskCount: await pendingCount(),
    ...resourceState,
  };
}

async function onPopupViewChanged(port: chrome.runtime.Port, view: PopupView): Promise<void> {
  await ready;
  if (!popupPorts.has(port)) {
    return;
  }
  const prevView = popupPorts.get(port);
  popupPorts.set(port, view);

  if (view === "resources") {
    await pushResourcesSlice(port);
  }

  if (view === "advanced") {
    const activeTabId = await resourceBridge.currentTabId();
    mediaBridge.setSubscription(activeTabId, true);
    const mediaPanelState = await mediaBridge.buildPanelState(activeTabId);
    if (popupPorts.get(port) === "advanced") {
      postToPort(port, {
        type: "state",
        patch: {
          tabId: activeTabId,
          featureStates: featureBridge.createFeatureStateMap(activeTabId),
          mediaItems: mediaPanelState.mediaItems,
          mediaPlaybackState: mediaPanelState.playbackState,
        },
      });
    }
  } else if (prevView === "advanced" && !hasViewPort("advanced")) {
    mediaBridge.setSubscription(null, false);
  }
}

async function setupBackground() {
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

  try {
    const selfInfo = await chrome.management.getSelf();
    desktopBridge.setInstallType(selfInfo.installType);
  } catch {
    desktopBridge.setInstallType("normal");
  }

  await loadBaseIcons();
  await desktopBridge.loadPersistentState();
  await resourceBridge.loadPersistentState();
  await featureBridge.loadPersistentState();

  const pending = await pendingCount();
  void syncPendingBadge(pending);
  void desktopBridge.connect(false, pending > 0);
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
      const draft = info.menuItemId === "gd-save-as";
      const headers = resourceBridge.headersForUrl(url, info.pageUrl ?? "");
      const result = await sendTaskOrEnqueue({
        type: "create_task",
        source: "download",
        draft,
        title: "",
        payload: { url, headers, filename: "", size: 0, supportsRange: false },
      });
      onTaskSent(result);
    })().catch(() => {});
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  void ready.then(() => desktopBridge.onReconnectAlarm(alarm));
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "HeartBeat") {
    port.postMessage("HeartBeat");
    return;
  }
  if (port.name !== "popup") {
    return;
  }

  popupPorts.set(port, "tasks");

  port.onMessage.addListener((message: PopupPortMessage) => {
    if (message?.type !== "set_view") {
      return;
    }
    void onPopupViewChanged(port, message.view);
  });

  port.onDisconnect.addListener(() => {
    const wasAdvanced = popupPorts.get(port) === "advanced";
    popupPorts.delete(port);
    if (wasAdvanced && !hasViewPort("advanced")) {
      mediaBridge.setSubscription(null, false);
    }
    if (popupPorts.size === 0) {
      if (resourcePushTimer !== null) {
        clearTimeout(resourcePushTimer);
        resourcePushTimer = null;
      }
      void resourceBridge.releaseAllMediaAccess();
    }
  });

  void (async () => {
    await ready;
    if (!popupPorts.has(port)) {
      return;
    }
    void desktopBridge.connect();
    const initialView = popupPorts.get(port) ?? "tasks";
    const state = await buildPopupState({ currentView: initialView });
    postToPort(port, {
      type: "state",
      patch: state,
      thumbnails: resourceBridge.thumbnailSnapshot(),
    });
  })();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  desktopBridge.onLocalStorageChanged(changes);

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
    pushToPorts({ type: "state", patch: settingsPatch });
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
    if (tabUrl && /^chrome-extension:|^moz-extension:/i.test(tabUrl)) {
      return;
    }
    await resourceBridge.setLastActiveTab(activeInfo.tabId);
    await pushActiveTabUpdate(activeInfo.tabId);
  });
});

chrome.windows?.onFocusChanged?.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }
  void ready.then(async () => {
    const tabId = await resourceBridge.refreshActiveTabFromBrowser();
    if (tabId != null) {
      await pushActiveTabUpdate(tabId);
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if ((!changeInfo.url && !changeInfo.title) || popupPorts.size === 0) {
    return;
  }
  void ready.then(async () => {
    const activeTabId = await resourceBridge.currentTabId();
    if (activeTabId === tabId) {
      await pushActiveTabUpdate(tabId);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void ready.then(async () => {
    resourceBridge.onTabRemoved(tabId);
    mediaBridge.onTabRemoved(tabId);
    featureBridge.onTabRemoved(tabId);
    await pushActiveTabUpdate();
  });
});

chrome.webNavigation.onCommitted.addListener((details) => {
  void ready.then(async () => {
    resourceBridge.onNavigationCommitted(details);
    featureBridge.onNavigationCommitted(details);
    if (details.frameId === 0) {
      mediaBridge.onNavigationCommitted(details.tabId);
      if (popupPorts.size > 0) {
        const activeTabId = await resourceBridge.currentTabId();
        if (activeTabId === details.tabId) {
          await pushActiveTabUpdate(details.tabId);
        }
      }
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
    void ready.then(async () => {
      const activeTabId = await resourceBridge.currentTabId();
      if (activeTabId === details.tabId) {
        await pushActiveTabUpdate(details.tabId);
      }
    });
  }
});

chrome.webRequest.onSendHeaders.addListener(
  (details) => {
    // Preflight and liveness probes share the media URL without carrying playback bytes or Range headers.
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    resourceBridge.onRequestHeaders(details);
  },
  { urls: ["<all_urls>"], types: CAPTURED_REQUEST_TYPES },
  onSendHeadersExtraInfoSpec(),
);

chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    resourceBridge.onRedirected(details);
  },
  { urls: ["<all_urls>"] },
);

chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.method === "OPTIONS" || details.method === "HEAD") { return; }
    void resourceBridge.captureNetworkResource(details);
  },
  { urls: ["<all_urls>"], types: CAPTURED_REQUEST_TYPES },
  onResponseStartedExtraInfoSpec(),
);

let isBypassKeyHeld = false;
let hasBypassBeenPressed = false;
const BYPASS_TS_KEY = "bypassTs";

const FFMPEG_ONLINE_URL = "https://ffmpeg.bmmmd.com/";
const ffmpegCache: { tab: number; data: Record<string, unknown>[] } = { tab: 0, data: [] };

async function shouldBypassDownload(): Promise<boolean> {
  if (isBypassKeyHeld) return true;
  if (hasBypassBeenPressed) return false;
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
) {
  let isCancelled = false;
  try {
    if (await shouldBypassDownload()) {
      return;
    }

    const finalUrl = downloadItem.finalUrl || downloadItem.url;
    await ready;

    if (!shouldTakeDownloads || !/^https?:/i.test(finalUrl)) {
      return;
    }

    if (skipDomains.size > 0 && downloadItem.referrer) {
      const referrerDomain = domainFromUrl(downloadItem.referrer);
      if (referrerDomain && skipDomains.has(referrerDomain)) { return; }
    }

    if (skipExtensions.size > 0) {
      const filename = downloadItem.filename || new URL(finalUrl).pathname.split("/").pop() || "";
      const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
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
    } catch {
      // Cleanup failed but the browser will still finish the download as fallback.
    }
  } finally {
    if (!isCancelled) {
      suggest?.();
    }
  }

  const result = await resourceBridge.routeBrowserDownload(downloadItem);
  if (result) {
    onTaskSent(result);
  }
}

function sendReply(sendResponse: (response?: unknown) => void, response: Promise<unknown>) {
  void response.then(sendResponse);
  return true;
}

if (chrome.downloads?.onDeterminingFilename?.addListener) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    void takeBrowserDownload(downloadItem, suggest);
    return true;
  });
} else if (chrome.downloads?.onCreated?.addListener) {
  chrome.downloads.onCreated.addListener((downloadItem) => {
    void takeBrowserDownload(downloadItem);
  });
}

// Exhaustive dispatcher for one-shot popup commands (shared/popup-protocol.ts).
// State mutations push incremental updates over the popup Port.
async function runPopupCommand(command: PopupCommand): Promise<CommandResult> {
  await ready;
  switch (command.type) {
    case "popup_set_token": {
      await desktopBridge.setToken(command.token.trim());
      const snapshot = desktopBridge.buildSnapshot();
      return {
        ok: true,
        message: snapshot.connectionState === "connected"
          ? chrome.i18n.getMessage("pairingTokenSaved")
          : snapshot.connectionMessage,
      };
    }
    case "popup_set_server_url": {
      await desktopBridge.setServerUrl(command.serverUrl);
      const snapshot = desktopBridge.buildSnapshot();
      return {
        ok: true,
        message: snapshot.connectionState === "connected"
          ? chrome.i18n.getMessage("serverUrlSaved")
          : snapshot.connectionMessage,
      };
    }
    case "popup_refresh_connection": {
      await desktopBridge.connect(true);
      const snapshot = desktopBridge.buildSnapshot();
      return { ok: true, message: snapshot.connectionMessage };
    }
    case "popup_set_take_downloads":
      shouldTakeDownloads = command.enabled;
      await chrome.storage.local.set({ [SHOULD_TAKE_DOWNLOADS_KEY]: shouldTakeDownloads });
      pushToPorts({ type: "state", patch: { shouldTakeDownloads } });
      return { ok: true };
    case "popup_set_media_button":
      await setMediaButtonEnabled(command.enabled);
      pushToPorts({ type: "state", patch: { isMediaButtonEnabled } });
      return { ok: true };
    case "popup_set_media_index": {
      mediaBridge.setMediaIndex(command.tabId, command.index);
      const mediaPanelState = await mediaBridge.buildPanelState(command.tabId);
      pushToPorts(
        {
          type: "state",
          patch: {
            mediaItems: mediaPanelState.mediaItems,
            mediaPlaybackState: mediaPanelState.playbackState,
          },
        },
        (view) => view === "advanced",
      );
      return { ok: true, playbackState: mediaPanelState.playbackState };
    }
    case "popup_request_pairing":
      void desktopBridge.requestPairing();
      return { ok: true, message: chrome.i18n.getMessage("confirmPairing") };
    case "popup_task_action":
      if (command.action === "open_when_done") {
        if (openWhenDoneIds.has(command.taskId)) {
          openWhenDoneIds.delete(command.taskId);
        } else {
          openWhenDoneIds.add(command.taskId);
        }
        pushToPorts({
          type: "state",
          patch: { tasks: withOpenWhenDone(desktopBridge.buildSnapshot().tasks) },
        });
        return { ok: true };
      }
      try {
        return await desktopBridge.sendRequest({
          type: "task_action",
          taskId: command.taskId,
          action: command.action,
        });
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorTaskActionFailed") };
      }
    case "popup_send_resource":
      return resourceBridge.sendResource(command.resourceId, command.variantUrl);
    case "popup_merge_resources":
      return resourceBridge.mergeResources(command.resourceIds);
    case "popup_remove_resources":
      resourceBridge.removeResources(command.resourceIds);
      return { ok: true };
    case "popup_probe_manifest":
      return resourceBridge.probeManifest(command.resourceId);
    case "popup_media_access": {
      const ok = await resourceBridge.setMediaAccess(command.resourceId, command.enabled);
      return ok ? { ok: true } : { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }
    case "popup_save_probe_result":
      return resourceBridge.saveProbeResult(command.resourceId, command.patch, command.error);
    case "popup_toggle_feature":
      try {
        const infoMessage = await featureBridge.toggleFeature(command.feature, command.tabId);
        pushToPorts({
          type: "state",
          patch: { featureStates: featureBridge.createFeatureStateMap(command.tabId) },
        });
        return { ok: true, message: infoMessage };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorFeatureToggleFailed") };
      }
    case "popup_media_action":
      try {
        const playbackState = await mediaBridge.runAction(command.action, command.value);
        pushToPorts(
          { type: "state", patch: { mediaPlaybackState: playbackState } },
          (view) => view === "advanced",
        );
        return { ok: true, message: "", playbackState };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorMediaActionFailed") };
      }
    case "popup_send_images": {
      let count = 0;
      for (const image of command.images) {
        const filename = toImageFilename(image.src);
        await sendTaskOrEnqueue({
          type: "create_task",
          source: "download",
          title: filename || image.alt.trim(),
          payload: {
            url: image.src,
            headers: resourceBridge.headersForUrl(image.src, command.pageUrl),
            filename,
            size: 0,
            supportsRange: false,
          },
        });
        count += 1;
      }
      return { ok: true, message: chrome.i18n.getMessage("imagesProcessed", [String(count)]) };
    }
    default:
      return unknownPopupCommand(command);
  }
}

// Reached only by a popup_ message whose type is not a known command. The `never` parameter
// makes the switch above exhaustive at compile time; at runtime it returns a structured
// error instead of throwing, so the caller still gets a response.
function unknownPopupCommand(command: never): CommandResult {
  return { ok: false, message: chrome.i18n.getMessage("errorUnknownCommand", [String((command as { type?: string }).type ?? "")]) };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return;
  }

  if (message.Message === "addMedia" && typeof message.url === "string") {
    void resourceBridge.capturePageResource(sender, {
      url: message.url,
      href: message.href,
      mime: message.mime,
      ext: message.extraExt,
      requestHeaders: message.requestHeaders,
    });
    sendResponse("ok");
    return true;
  }

  if (message.Message === "popupAddKey" && typeof message.data === "string") {
    const tabId = sender.tab?.id;
    if (tabId) { resourceBridge.addKey(tabId, message.data); }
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

  if (typeof message.type !== "string") {
    return;
  }

  if (message.type === "bridge_page_command") {
    void featureBridge.onBridgeScriptCommand(message.payload, sender).then(async () => {
      const tabId = sender.tab?.id;
      if (!tabId || popupPorts.size === 0) {
        return;
      }
      const activeTabId = await resourceBridge.currentTabId();
      if (activeTabId === tabId) {
        pushToPorts({
          type: "state",
          patch: { featureStates: featureBridge.createFeatureStateMap(tabId) },
        });
      }
    });
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "page_download_media") {
    return sendReply(sendResponse, ready.then(async () => {
      const result = await resourceBridge.downloadPageMedia(sender, {
        selection: message.selection,
        href: String(message.href ?? ""),
        title: String(message.title ?? ""),
        mediaLabel: typeof message.mediaLabel === "string" ? message.mediaLabel : undefined,
      });
      onTaskSent(result);
      return result;
    }));
  }

  if (message.type === "media_metadata" && (Array.isArray(message.tracks) || Array.isArray(message.partUrls))) {
    const sessionId = message.sessionId ? `${sender.frameId ?? 0}:${message.sessionId}` : undefined;
    const trackComposition: TrackComposition | undefined =
      message.trackComposition === "video_only"
      || message.trackComposition === "audio_only"
      || message.trackComposition === "muxed"
        ? message.trackComposition
        : undefined;
    void ready.then(() => {
      resourceBridge.enrich(Array.isArray(message.tracks) ? message.tracks : [], {
        mime: message.mime,
        trackComposition,
        duration: message.duration,
        videoWidth: message.videoWidth,
        videoHeight: message.videoHeight,
        isLive: message.isLive,
        thumbnailDataUrl: message.thumbnailDataUrl,
        sessionId,
        mediaLabel: typeof message.mediaLabel === "string" ? message.mediaLabel : undefined,
        isStreamPart: message.isStreamPart,
        variants: message.variants,
        partUrls: message.partUrls,
        tabId: sender.tab?.id,
      });
    });
    return;
  }

  if (message.type === "media_playback_event" && sender.tab?.id) {
    const panel = mediaBridge.onPlaybackEvent(sender.tab.id, message);
    if (panel) {
      pushToPorts(
        {
          type: "state",
          patch: {
            mediaItems: panel.mediaItems,
            mediaPlaybackState: panel.playbackState,
          },
        },
        (view) => view === "advanced",
      );
    }
    return;
  }

  if (message.type === "request_tab_video_resources") {
    const tabId = sender.tab?.id;
    return sendReply(sendResponse, ready.then(() => ({
      urls: tabId ? resourceBridge.videoResourcesByTab(tabId) : [],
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
  // forward arbitrary runtime messages through cat-catch's content script, so the sender —
  // not just the type prefix — is the guard: only the extension's own popup (a
  // chrome-extension:// page, never a tab) may reach the dispatcher. That lets the cast trust
  // the payload, since the popup is the sole, typed caller.
  if (message.type.startsWith("popup_")) {
    if (!sender.url?.startsWith("chrome-extension://") && !sender.url?.startsWith("moz-extension://")) { return; }
    return sendReply(sendResponse, runPopupCommand(message as PopupCommand));
  }
});

chrome.runtime.onSuspend.addListener(() => {
  void resourceBridge.flushState();
});

const ready = setupBackground();
