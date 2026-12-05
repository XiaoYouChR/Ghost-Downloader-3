import type {CommandResult, MediaMetaPatch, Resource, ResourceCollectionState} from "../shared/types";
import {
  domainFromUrl,
  fileExtension,
  filenameFromUrl,
  isCapturable,
  isManifestResource,
  mergeBlockReason,
  mimeFromUrl,
  sortResourcesForOnlineMerge,
} from "../shared/utils";
import {isCatCatchM3u8, isCatCatchMedia, isCatCatchMpd} from "../shared/cat-catch";
import {parseMediaHead} from "../page-media/attribution/media-head";
import type {Selection} from "../page-media/types";
import {
  BRIDGE_HEADER_SNAPSHOTS_KEY,
  BRIDGE_LAST_ACTIVE_TAB_KEY,
  BRIDGE_REDIRECTS_KEY,
  BRIDGE_RESOURCE_CACHE_KEY,
  BRIDGE_THUMBNAILS_KEY,
  HEADER_PERSIST_DEBOUNCE_MS,
  MEDIA_ACCESS_RULE_ID_BASE,
  RESOURCE_PERSIST_DEBOUNCE_MS,
} from "./constants";
import {findTab, loadSessionState, queryTabs, saveSessionState} from "./chrome-helpers";
import type {CreateTaskRequest} from "./desktop-bridge";
import {resourceNameFromCapture, taskNameForResource, taskTitleForResources} from "./download-spec";
import {
  isAllowedHeader,
  ResourceCache,
  selectAllowedHeaders,
  urlWithoutHash,
  type HeaderSnapshot,
} from "./resource-cache";

const MEDIA_ACCESS_HEADERS = ["referer", "origin", "cookie", "user-agent", "authorization"] as const;
const MANIFEST_PROBE_TIMEOUT_MS = 12_000;
const MANIFEST_PROBE_MAX_BYTES = 64 * 1024;

// From cat-catch's addMedia path — DOM-side discovery pushed up by capturePageResource.
type CapturePayload = {
  url: string;
  href?: string;
  filename?: string;
  mime?: string;
  ext?: string;
  resourceUrls?: string[];
  requestHeaders?: Record<string, string>;
};

// From overlay click — strategy already disambiguated against the right <video>, so
// background just augments with headers and dispatches.
type ClickPayload = {
  selection: Selection;
  href: string;
  title: string;
  mediaLabel?: string;
};

type NetworkResponseMeta = {
  size: number;
  mime: string;
  filename: string;
  supportsRange: boolean;
  cookie: string;
};

export interface ResourceBridgeOptions {
  sendDesktopRequest: (request: CreateTaskRequest) => Promise<CommandResult>;
  onResourcesChanged?: () => void;
  onThumbnailAdded?: (id: string, dataUrl: string) => void;
}

async function readResponseHead(response: Response, limitBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(await response.arrayBuffer()).subarray(0, limitBytes);
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(limitBytes);
  let total = 0;
  try {
    while (total < limitBytes) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      const copyLen = Math.min(value.byteLength, limitBytes - total);
      buffer.set(value.subarray(0, copyLen), total);
      total += copyLen;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return buffer.subarray(0, total);
}

export function createResourceBridge(options: ResourceBridgeOptions) {
  const { sendDesktopRequest, onResourcesChanged, onThumbnailAdded } = options;
  const extensionUrl = new URL(chrome.runtime.getURL(""));
  const extensionOrigin = extensionUrl.origin;
  const extensionHost = extensionUrl.host;

  let resourcePersistTimer: number | null = null;
  let headerPersistTimer: number | null = null;
  let loadedFromStorage = false;
  let lastActiveTabId: number | null = null;

  const mediaAccessRules = new Map<string, { ruleId: number; refs: number; ready: Promise<boolean> }>();
  let nextMediaAccessRuleId = MEDIA_ACCESS_RULE_ID_BASE;

  const cache = new ResourceCache({
    onResourcesChange: () => {
      scheduleResourceStateSave();
      onResourcesChanged?.();
    },
    onHeadersChange: scheduleHeaderStateSave,
    onThumbnailAdded,
  });

  function scheduleResourceStateSave() {
    if (resourcePersistTimer !== null) {
      return;
    }
    resourcePersistTimer = self.setTimeout(() => {
      resourcePersistTimer = null;
      void saveSessionState({
        [BRIDGE_RESOURCE_CACHE_KEY]: cache.resourcesSnapshot(),
        [BRIDGE_REDIRECTS_KEY]: cache.redirectsSnapshot(),
        [BRIDGE_THUMBNAILS_KEY]: cache.thumbnailSnapshot(),
      });
    }, RESOURCE_PERSIST_DEBOUNCE_MS);
  }

  function scheduleHeaderStateSave() {
    if (headerPersistTimer !== null) {
      return;
    }
    headerPersistTimer = self.setTimeout(() => {
      headerPersistTimer = null;
      void saveSessionState({
        [BRIDGE_HEADER_SNAPSHOTS_KEY]: cache.headersSnapshot(),
      });
    }, HEADER_PERSIST_DEBOUNCE_MS);
  }

  // SW suspension loses all in-memory state; flush both pending debounced writers immediately.
  async function flushState() {
    const writes: Record<string, unknown> = {};
    if (resourcePersistTimer !== null) {
      clearTimeout(resourcePersistTimer);
      resourcePersistTimer = null;
      writes[BRIDGE_RESOURCE_CACHE_KEY] = cache.resourcesSnapshot();
      writes[BRIDGE_REDIRECTS_KEY] = cache.redirectsSnapshot();
      writes[BRIDGE_THUMBNAILS_KEY] = cache.thumbnailSnapshot();
    }
    if (headerPersistTimer !== null) {
      clearTimeout(headerPersistTimer);
      headerPersistTimer = null;
      writes[BRIDGE_HEADER_SNAPSHOTS_KEY] = cache.headersSnapshot();
    }
    if (Object.keys(writes).length > 0) {
      await saveSessionState(writes);
    }
  }

  function basenameOf(path: string): string {
    const trimmed = path.trim();
    if (!trimmed) { return ""; }
    const slashIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
  }

  function isCapturableUrl(url: string): boolean {
    return /^https?:/i.test(url);
  }

  function hasSharedPathPrefix(left: string, right: string): boolean {
    const normalizedLeft = urlWithoutHash(left);
    const normalizedRight = urlWithoutHash(right);
    if (!normalizedLeft || !normalizedRight) {
      return false;
    }
    return normalizedLeft === normalizedRight || normalizedLeft.startsWith(normalizedRight) || normalizedRight.startsWith(normalizedLeft);
  }

  async function tabIdByPageUrl(pageUrl: string): Promise<number | null> {
    const normalizedPageUrl = urlWithoutHash(pageUrl);
    if (!normalizedPageUrl) {
      return null;
    }

    const tabs = await queryTabs({});
    const exactMatch = tabs.find((tab) => tab.id && tab.url && hasSharedPathPrefix(tab.url, normalizedPageUrl));
    if (exactMatch?.id) {
      return exactMatch.id;
    }

    try {
      const initiatorUrl = new URL(normalizedPageUrl);
      const originMatch = tabs.find((tab) => {
        if (!tab.id || !tab.url) {
          return false;
        }
        try {
          return new URL(tab.url).origin === initiatorUrl.origin;
        } catch {
          return false;
        }
      });
      if (originMatch?.id) {
        return originMatch.id;
      }
    } catch {
      // Ignore invalid page URLs.
    }

    return null;
  }

  async function setLastActiveTab(tabId: number | null) {
    if (lastActiveTabId === tabId) {
      return;
    }
    lastActiveTabId = tabId;
    await saveSessionState({ [BRIDGE_LAST_ACTIVE_TAB_KEY]: lastActiveTabId ?? 0 });
  }

  function isExtensionTab(tab: chrome.tabs.Tab | null | undefined): boolean {
    return /^chrome-extension:|^moz-extension:/i.test(tab?.url || tab?.pendingUrl || "");
  }

  async function refreshActiveTabFromBrowser(): Promise<number | null> {
    const tabs = await queryTabs({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    if (isExtensionTab(activeTab)) {
      if (lastActiveTabId == null) {
        return null;
      }
      const previous = await findTab(lastActiveTabId);
      if (previous?.id && !isExtensionTab(previous)) {
        return previous.id;
      }
      await setLastActiveTab(null);
      return null;
    }
    const tabId = activeTab?.id ?? null;
    await setLastActiveTab(tabId);
    return tabId;
  }

  async function currentTabId(preferredTabId: number | null = null): Promise<number | null> {
    if (preferredTabId != null) {
      const preferredTab = await findTab(preferredTabId);
      if (preferredTab?.id && !isExtensionTab(preferredTab)) {
        await setLastActiveTab(preferredTab.id);
        return preferredTab.id;
      }
    }

    const activeTabId = await refreshActiveTabFromBrowser();
    if (activeTabId != null) {
      return activeTabId;
    }

    if (lastActiveTabId != null) {
      const current = await findTab(lastActiveTabId);
      if (current?.id && !isExtensionTab(current)) {
        return current.id;
      }
      await setLastActiveTab(null);
    }

    return null;
  }

  async function tabIdForPageMessage(sender: chrome.runtime.MessageSender, href?: string): Promise<number | null> {
    if (sender.tab?.id) {
      if (sender.tab.active) {
        await setLastActiveTab(sender.tab.id);
      }
      return sender.tab.id;
    }

    const normalizedHref = href?.trim() ?? "";
    if (normalizedHref) {
      const matchedTabId = await tabIdByPageUrl(normalizedHref);
      if (matchedTabId != null) {
        return matchedTabId;
      }
    }

    return currentTabId();
  }

  async function tabIdForNetworkRequest(details: chrome.webRequest.OnResponseStartedDetails): Promise<number | null> {
    if (details.tabId > 0) {
      return details.tabId;
    }
    const snapshotTabId = cache.headerSnapshotByUrl(details.url)?.tabId;
    if (snapshotTabId != null) {
      return snapshotTabId;
    }
    const matchedTabId = await tabIdByPageUrl(details.initiator ?? "");
    return matchedTabId ?? currentTabId();
  }

  function toResponseMeta(headers: chrome.webRequest.HttpHeader[] | undefined): NetworkResponseMeta {
    const meta: NetworkResponseMeta = { size: 0, mime: "", filename: "", supportsRange: false, cookie: "" };
    let contentLengthSize = 0;
    let contentRangeSize = 0;
    const cookies: string[] = [];
    for (const header of headers ?? []) {
      const name = (header.name ?? "").toLowerCase();
      const value = (header.value ?? "").trim();
      if (name === "content-length") {
        const size = Number.parseInt(value, 10);
        contentLengthSize = Number.isFinite(size) && size > 0 ? size : contentLengthSize;
      } else if (name === "content-type") {
        meta.mime = value.split(";")[0]?.trim().toLowerCase() ?? "";
      } else if (name === "content-disposition") {
        const match = /filename\*\s*=\s*UTF-8''([^;]+)|filename\s*=\s*"?([^";]+)"?/i.exec(value);
        const filename = match?.[1] ?? match?.[2] ?? "";
        try {
          meta.filename = basenameOf(decodeURIComponent(filename));
        } catch {
          meta.filename = basenameOf(filename);
        }
      } else if (name === "accept-ranges") {
        meta.supportsRange = value.toLowerCase().includes("bytes");
      } else if (name === "content-range") {
        const size = Number.parseInt(value.split("/")[1] ?? "", 10);
        contentRangeSize = Number.isFinite(size) && size > 0 ? size : contentRangeSize;
        meta.supportsRange = true;
      } else if (name === "set-cookie") {
        const pair = value.split(";", 1)[0]?.trim() ?? "";
        const eqIndex = pair.indexOf("=");
        if (eqIndex > 0 && eqIndex < pair.length - 1) {
          cookies.push(pair);
        }
      }
    }
    meta.size = contentRangeSize || contentLengthSize;
    meta.cookie = cookies.join("; ");
    return meta;
  }

  function shouldCapture(url: string, type: string, extension: string, mime: string): boolean {
    return isCapturableUrl(url) && (type === "media" || isCapturable(extension, mime));
  }

  // Cross-origin opaque requests get the literal string "null" here.
  function initiatorOf(details: { initiator?: string }): string {
    return details.initiator && details.initiator !== "null" ? details.initiator : "";
  }

  async function downloadResourceViaBrowser(resource: Resource): Promise<void> {
    if (!chrome.downloads?.download) {
      throw new Error(chrome.i18n.getMessage("errorSendFailed"));
    }
    const filename = taskNameForResource(resource);

    return new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url: resource.url,
          filename,
        },
        (downloadId) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            reject(new Error(lastError.message));
            return;
          }
          if (typeof downloadId !== "number") {
            reject(new Error(chrome.i18n.getMessage("errorBrowserNoDownloadId")));
            return;
          }
          resolve();
        },
      );
    });
  }

  async function loadPersistentState() {
    const bridgeState = await loadSessionState<{
      [BRIDGE_RESOURCE_CACHE_KEY]: Record<string, Resource[]>;
      [BRIDGE_HEADER_SNAPSHOTS_KEY]: HeaderSnapshot[];
      [BRIDGE_REDIRECTS_KEY]: Record<string, string>;
      [BRIDGE_THUMBNAILS_KEY]: Record<string, string>;
      [BRIDGE_LAST_ACTIVE_TAB_KEY]: number;
    }>({
      [BRIDGE_RESOURCE_CACHE_KEY]: {},
      [BRIDGE_HEADER_SNAPSHOTS_KEY]: [],
      [BRIDGE_REDIRECTS_KEY]: {},
      [BRIDGE_THUMBNAILS_KEY]: {},
      [BRIDGE_LAST_ACTIVE_TAB_KEY]: 0,
    });

    cache.load({
      resources: bridgeState[BRIDGE_RESOURCE_CACHE_KEY] ?? {},
      headers: bridgeState[BRIDGE_HEADER_SNAPSHOTS_KEY] ?? [],
      redirects: bridgeState[BRIDGE_REDIRECTS_KEY] ?? {},
      thumbnails: bridgeState[BRIDGE_THUMBNAILS_KEY] ?? {},
    });

    const storedTabId = Number(bridgeState[BRIDGE_LAST_ACTIVE_TAB_KEY] ?? 0) || null;
    if (lastActiveTabId === null) {
      lastActiveTabId = storedTabId;
    }
    loadedFromStorage = true;
  }

  function addResource(
    url: string,
    tabId: number,
    tab: chrome.tabs.Tab | null,
    pageUrl: string,
    parts: {
      filename: string;
      mime: string;
      size: number;
      supportsRange: boolean;
      extraHeaders?: Record<string, string>;
    },
  ) {
    const headerSnapshot = cache.headerSnapshotByUrl(url);
    const headers = headerSnapshot?.hasRequestHeaders
      ? cache.headersForUrl(url)
      : {
          ...(parts.extraHeaders ?? {}),
          ...cache.headersForUrl(url, parts.extraHeaders?.referer || pageUrl || tab?.url || ""),
        };

    cache.add({
      id: `${tabId}:${urlWithoutHash(url, true)}`,
      tabId,
      url,
      pageTitle: tab?.title ?? "",
      pageUrl: pageUrl || tab?.url || "",
      filename: parts.filename,
      mime: parts.mime,
      size: parts.size,
      supportsRange: parts.supportsRange || Boolean(headerSnapshot?.supportsRange),
      requestHeaders: headers,
      capturedAt: Date.now(),
    });
  }

  async function capturePageResource(sender: chrome.runtime.MessageSender, payload: CapturePayload) {
    const tabId = await tabIdForPageMessage(sender, payload.href);
    if (!tabId || !/^(https?:|blob:)/i.test(payload.url)) {
      return;
    }

    const tab = await findTab(tabId);
    addResource(payload.url, tabId, tab, payload.href ?? tab?.url ?? "", {
      filename: resourceNameFromCapture(payload),
      mime: payload.mime?.toLowerCase() || mimeFromUrl(payload.url),
      size: 0,
      supportsRange: false,
      extraHeaders: selectAllowedHeaders(payload.requestHeaders),
    });
  }

  async function captureNetworkResource(details: chrome.webRequest.OnResponseStartedDetails) {
    if (details.initiator === extensionOrigin) {
      return;
    }
    const meta = toResponseMeta(details.responseHeaders);
    if (details.statusCode >= 400 || meta.mime === "text/html" || meta.mime === "application/xhtml+xml") {
      return;
    }
    meta.mime = mimeFromUrl(details.url) || meta.mime;
    const responseSupportsRange = meta.supportsRange || details.statusCode === 206;
    if (isCapturableUrl(details.url) && (meta.cookie || responseSupportsRange || meta.size > 0)) {
      cache.setHeaderSnapshot(
        details.url,
        meta.cookie ? { cookie: meta.cookie } : {},
        details.tabId > 0 ? details.tabId : lastActiveTabId,
        responseSupportsRange,
        meta.size,
      );
    }

    if (!shouldCapture(details.url, details.type, fileExtension(meta.filename || filenameFromUrl(details.url)), meta.mime)) {
      return;
    }

    const tabId = await tabIdForNetworkRequest(details);
    if (!tabId) {
      return;
    }

    const tab = await findTab(tabId);
    addResource(details.url, tabId, tab, initiatorOf(details), {
      filename: meta.filename || basenameOf(filenameFromUrl(details.url)) || "resource",
      mime: meta.mime,
      size: meta.size,
      supportsRange: responseSupportsRange,
    });
  }

  async function routeBrowserDownload(downloadItem: chrome.downloads.DownloadItem): Promise<CommandResult | null> {
    const finalUrl = downloadItem.finalUrl || downloadItem.url;
    const matchedResource = cache.resourceByUrl(finalUrl) ?? cache.resourceByUrl(downloadItem.url);
    const filename =
      basenameOf(downloadItem.filename)
      || basenameOf(matchedResource?.filename ?? "")
      || basenameOf(filenameFromUrl(finalUrl))
      || "resource";

    const headerSnapshot = cache.headerSnapshotByUrl(finalUrl) ?? cache.headerSnapshotByUrl(downloadItem.url);
    const headers = cache.headersForUrl(finalUrl, downloadItem.referrer);

    try {
      return await sendDesktopRequest({
        type: "create_task",
        source: "download",
        title: filename,
        payload: {
          url: finalUrl,
          headers,
          filename: filename,
          size:
            typeof downloadItem.totalBytes === "number" && downloadItem.totalBytes > 0
              ? downloadItem.totalBytes
              : matchedResource?.size || headerSnapshot?.size || 0,
          supportsRange: Boolean(
            matchedResource?.supportsRange
            || headerSnapshot?.supportsRange
            || downloadItem.canResume === true,
          ),
        },
      });
    } catch {
      // Browser download was already intercepted — the user already lost it from the
      // browser's download tray, so a desktop handoff failure here is unrecoverable anyway.
      return null;
    }
  }

  async function sendHttpResourceToDesktop(resource: Resource): Promise<CommandResult> {
    const keys = keysForTab(resource.tabId);
    const payload = {
      url: resource.url,
      headers: resource.requestHeaders,
      filename: taskNameForResource(resource),
      size: resource.size,
      supportsRange: resource.supportsRange,
      ...(keys.length > 0 ? { decryptionKeys: keys } : {}),
    };
    try {
      const result = await sendDesktopRequest({
        type: "create_task",
        source: "resource",
        title: taskTitleForResources([resource]),
        payload,
      });

      if (result.ok) {
        cache.setSent(resource.id);
        return {
          ...result,
          message: result.message || chrome.i18n.getMessage("resourceSentToDesktop"),
        };
      }
      return result;
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed"),
      };
    }
  }

  async function sendResource(resourceId: string, variantUrl?: string): Promise<CommandResult> {
    const resource = cache.resourceById(resourceId) ?? null;
    if (!resource) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }

    if (variantUrl) {
      const variantHeaders = cache.headersForUrl(variantUrl);
      const requestHeaders = cache.headerSnapshotByUrl(variantUrl)?.hasRequestHeaders
        ? variantHeaders
        : Object.keys(variantHeaders).length > 0
          ? { ...resource.requestHeaders, ...variantHeaders }
          : resource.requestHeaders;
      const variant = resource.variants?.find((item) => item.url === variantUrl);
      const variantExt = fileExtension(filenameFromUrl(variantUrl));
      const isParentMpd = isCatCatchMpd(fileExtension(filenameFromUrl(resource.url)), resource.mime);
      const isNonManifestMedia = Boolean(variantExt) && !/^\d+$/.test(variantExt) && !isCatCatchM3u8(variantExt) && !isCatCatchMpd(variantExt);
      const fallbackMime = isParentMpd || (isManifestResource(resource) && isNonManifestMedia) ? "" : resource.mime;
      const variantMime = variant?.mime || mimeFromUrl(variantUrl) || fallbackMime;
      return sendHttpResourceToDesktop({
        ...resource,
        url: variantUrl,
        filename: filenameFromUrl(variantUrl) || resource.filename,
        mime: variantMime,
        size: 0,
        requestHeaders,
      });
    }

    if (resource.url.startsWith("blob:")) {
      try {
        await downloadResourceViaBrowser(resource);
        cache.setSent(resource.id);
        return { ok: true, message: chrome.i18n.getMessage("resourceSentToBrowser") };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed") };
      }
    }

    return sendHttpResourceToDesktop(resource);
  }

  // Strategy already proved this URL belongs to the active video, so we must dispatch
  // something — desktop range-probes whatever metadata we can't fill in. The synthesized
  // row goes into the cache so setSent can find it and a later webRequest event can merge
  // real size/headers into it.
  async function resourceForMediaUrl(
    url: string,
    tabId: number,
    payload: ClickPayload,
    fallbackTitle?: string,
  ): Promise<Resource> {
    const id = `${tabId}:${urlWithoutHash(url, true)}`;
    const existing = cache.resourceById(id) ?? await cache.waitForResource(id, 1500);
    if (existing) {
      if (payload.mediaLabel && existing.mediaLabel !== payload.mediaLabel) {
        cache.enrich([{ url: existing.url }], { mediaLabel: payload.mediaLabel, tabId });
      }
      return existing;
    }

    const pageUrl = payload.href || "";
    const snapshot = cache.headerSnapshotByUrl(url);
    const headers = cache.headersForUrl(url, pageUrl);
    const synthesized: Resource = {
      id,
      tabId,
      url,
      pageTitle: payload.title || fallbackTitle || "",
      pageUrl,
      mediaLabel: payload.mediaLabel,
      filename: basenameOf(filenameFromUrl(url)) || "resource",
      mime: mimeFromUrl(url),
      size: 0,
      supportsRange: Boolean(snapshot?.supportsRange),
      requestHeaders: headers,
      capturedAt: Date.now(),
    };
    cache.add(synthesized);
    console.warn(
      "[GD Bridge] resourceForMediaUrl synthesized fallback (no webRequest row within 1500ms)",
      { url: synthesized.url, hasSnapshot: Boolean(snapshot), hasReferer: Boolean(headers.referer) },
    );
    return cache.resourceById(id) ?? synthesized;
  }

  async function downloadPageMedia(sender: chrome.runtime.MessageSender, payload: ClickPayload): Promise<CommandResult> {
    const tabId = await tabIdForPageMessage(sender, payload.href);
    if (!tabId) {
      return { ok: false, message: chrome.i18n.getMessage("errorNoActiveTab") };
    }

    const selection = payload.selection;
    if (!selection || typeof selection !== "object") {
      return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") };
    }

    if (selection.kind === "single" || selection.kind === "stream") {
      if (!selection.url) {
        return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") };
      }
      const resource = await resourceForMediaUrl(selection.url, tabId, payload, sender.tab?.title);
      return sendHttpResourceToDesktop(resource);
    }

    if (selection.kind === "merge") {
      if (!selection.video || !selection.audio) {
        return { ok: false, message: chrome.i18n.getMessage("errorInvalidMergeRequest") };
      }
      const [video, audio] = await Promise.all([
        resourceForMediaUrl(selection.video, tabId, payload, sender.tab?.title),
        resourceForMediaUrl(selection.audio, tabId, payload, sender.tab?.title),
      ]);
      return sendMergeResources([video, audio]);
    }

    if (selection.kind === "external") {
      if (!selection.pageUrl) {
        return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") };
      }
      // The desktop's yt-dlp extracts the media from the page URL; forward login cookies for gated videos.
      try {
        return await sendDesktopRequest({
          type: "create_task",
          source: "page_media",
          title: "",
          payload: {
            url: selection.pageUrl,
            pageUrl: payload.href || selection.pageUrl,
            pageTitle: payload.title || "",
            headers: cache.headersForUrl(selection.pageUrl),
          },
        });
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed"),
        };
      }
    }

    return { ok: false, message: chrome.i18n.getMessage("errorUnknownDownloadType") };
  }

  async function sendMergeResources(resources: Resource[]): Promise<CommandResult> {
    if (resources.length !== 2) {
      return { ok: false, message: chrome.i18n.getMessage("errorMergeRequiresTwoResources") };
    }
    try {
      const result = await sendDesktopRequest({
        type: "create_task",
        source: "resource_merge",
        title: taskTitleForResources(resources, "merged-media"),
        payload: {
          resources: resources.map((resource) => ({
            url: resource.url,
            filename: taskNameForResource(resource),
            mime: resource.mime,
            size: resource.size,
            headers: resource.requestHeaders,
            pageTitle: resource.pageTitle,
            supportsRange: resource.supportsRange,
          })),
        },
      });
      if (result.ok) {
        resources.forEach((resource) => cache.setSent(resource.id));
        return { ...result, message: result.message || chrome.i18n.getMessage("mergeTaskSentToDesktop") };
      }
      return result;
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorMergeFailed") };
    }
  }

  async function mergeResources(resourceIds: string[]): Promise<CommandResult> {
    const ids = [...new Set(resourceIds.filter(Boolean))];
    const resources = ids
      .map((resourceId) => cache.resourceById(resourceId) ?? null)
      .filter((resource): resource is Resource => resource != null);

    if (mergeBlockReason(resources) !== null) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourcesNotMergeable") };
    }

    return sendMergeResources(sortResourcesForOnlineMerge(resources));
  }

  // Temporary ref-counted DNR session rules inject captured Referer/Cookie/Origin headers
  // so popup preview/probe and SW manifest fetch pass CDN hotlink checks.
  async function setMediaAccess(resourceId: string, enabled: boolean): Promise<boolean> {
    if (!chrome.declarativeNetRequest?.updateSessionRules) {
      return false;
    }
    const existing = mediaAccessRules.get(resourceId);
    if (enabled) {
      if (existing) {
        existing.refs += 1;
        return existing.ready;
      }
      const resource = cache.resourceById(resourceId);
      if (!resource || !isCapturableUrl(resource.url)) {
        return false;
      }
      const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [];
      for (const name of MEDIA_ACCESS_HEADERS) {
        const value = resource.requestHeaders[name];
        if (value) {
          requestHeaders.push({ header: name, operation: "set", value });
        }
      }
      // Untaint canvas frame capture on cross-origin CDNs that omit CORS headers; scoped strictly to extensionHost.
      const responseHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [
        { header: "Access-Control-Allow-Origin", operation: "set", value: "*" },
      ];
      const parsed = new URL(resource.url);
      const condition: chrome.declarativeNetRequest.RuleCondition = {
        initiatorDomains: [extensionHost],
        resourceTypes: ["media", "xmlhttprequest"],
        ...(resource.url.length <= 1024 && !resource.url.includes("|")
          ? { urlFilter: resource.url }
          : { requestDomains: [parsed.hostname] }),
      };
      const ruleId = nextMediaAccessRuleId++;
      const ready = chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
          id: ruleId,
          action: {
            type: "modifyHeaders",
            ...(requestHeaders.length > 0 ? { requestHeaders } : {}),
            responseHeaders,
          },
          condition,
        }],
      }).then(() => true, () => {
        if (mediaAccessRules.get(resourceId)?.ruleId === ruleId) {
          mediaAccessRules.delete(resourceId);
        }
        return false;
      });
      mediaAccessRules.set(resourceId, { ruleId, refs: 1, ready });
      return ready;
    }

    if (!existing) {
      return true;
    }
    existing.refs -= 1;
    if (existing.refs > 0) {
      return true;
    }
    mediaAccessRules.delete(resourceId);
    await existing.ready.catch(() => {});
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [existing.ruleId] }).catch(() => {});
    return true;
  }

  async function releaseAllMediaAccess(): Promise<void> {
    if (mediaAccessRules.size === 0 || !chrome.declarativeNetRequest?.updateSessionRules) {
      return;
    }
    const entries = [...mediaAccessRules.values()];
    mediaAccessRules.clear();
    await Promise.allSettled(entries.map((entry) => entry.ready));
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: entries.map((entry) => entry.ruleId),
    }).catch(() => {});
  }

  async function probeManifest(resourceId: string): Promise<CommandResult> {
    const resource = cache.resourceById(resourceId);
    if (!resource) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }
    await setMediaAccess(resourceId, true);
    try {
      const response = await fetch(resource.url, { signal: AbortSignal.timeout(MANIFEST_PROBE_TIMEOUT_MS) });
      if (!response.ok) {
        const message = `HTTP ${response.status}`;
        cache.setProbeResult(resourceId, { error: message });
        return { ok: false, message };
      }
      const bytes = await readResponseHead(response, MANIFEST_PROBE_MAX_BYTES);
      const probe = parseMediaHead(bytes, response.url || resource.url);
      if (probe.meta) {
        cache.setProbeResult(resourceId, { patch: probe.meta });
        if (probe.meta.variants) {
          for (const variant of probe.meta.variants) {
            const mime = variant.role === "audio" ? (variant.mime || "audio/mpegurl") : variant.mime;
            cache.enrich([{ url: variant.url, mime }], {
              videoWidth: variant.videoWidth,
              videoHeight: variant.videoHeight,
              sessionId: resource.sessionId,
              tabId: resource.tabId,
            });
          }
        }
        if (probe.meta.partUrls?.length) {
          cache.enrich([], { partUrls: probe.meta.partUrls, tabId: resource.tabId });
        }
        return { ok: true };
      }
      const message = "Unsupported manifest";
      cache.setProbeResult(resourceId, { error: message });
      return { ok: false, message };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      cache.setProbeResult(resourceId, { error: message });
      return { ok: false, message };
    } finally {
      await setMediaAccess(resourceId, false);
    }
  }

  function removeResources(ids: string[]): number {
    return cache.remove(ids);
  }

  function saveProbeResult(id: string, patch?: MediaMetaPatch, error?: string): CommandResult {
    const ok = error
      ? cache.setProbeResult(id, { error })
      : cache.setProbeResult(id, { patch: patch ?? {} });
    return ok ? { ok: true } : { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
  }

  function buildPopupStateData(resolvedTabId: number | null, activeTab: chrome.tabs.Tab | null) {
    const canCaptureCurrentTab = Boolean(activeTab?.url && isCapturableUrl(activeTab.url));
    let resourceState: ResourceCollectionState = "ready";
    if (!loadedFromStorage) {
      resourceState = "restoring";
    } else if (!canCaptureCurrentTab) {
      resourceState = "unavailable";
    }

    const { current, other } = cache.popupResources(resolvedTabId);
    return {
      resourceState,
      currentResources: current,
      otherResources: other,
      activePageDomain: domainFromUrl(activeTab?.url ?? ""),
    };
  }

  function onTabRemoved(tabId: number) {
    cache.clear({ tabId });
    keysByTab.delete(tabId);
    if (lastActiveTabId === tabId) {
      void setLastActiveTab(null);
    }
  }

  function onNavigationCommitted(details: chrome.webNavigation.WebNavigationTransitionCallbackDetails) {
    if (details.tabId <= 0 || details.frameId !== 0) {
      return;
    }
    cache.clear({ tabId: details.tabId });
    keysByTab.delete(details.tabId);
  }

  function onRequestHeaders(details: chrome.webRequest.OnSendHeadersDetails) {
    if (details.initiator === extensionOrigin) {
      return;
    }
    const headers: Record<string, string> = {};
    let supportsRange = false;
    for (const header of details.requestHeaders ?? []) {
      const name = (header.name ?? "").trim().toLowerCase();
      if (!name) {
        continue;
      }
      const value = (header.value ?? "").trim();
      if (!value) {
        continue;
      }
      if (name === "range" && value.toLowerCase().startsWith("bytes=")) {
        supportsRange = true;
        continue;
      }
      if (isAllowedHeader(name)) {
        headers[name] = value;
      }
    }
    cache.setHeaderSnapshot(
      details.url,
      headers,
      details.tabId > 0 ? details.tabId : lastActiveTabId,
      supportsRange,
      0,
      true,
    );
  }

  const keysByTab = new Map<number, Set<string>>();

  function base64ToHex(b64: string): string {
    try {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      if (bytes.length !== 16 && bytes.length !== 32) { return ""; }
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    } catch { return ""; }
  }

  function addKey(tabId: number, base64Key: string): void {
    const hex = base64ToHex(base64Key);
    if (!hex) { return; }
    let keys = keysByTab.get(tabId);
    if (!keys) { keys = new Set(); keysByTab.set(tabId, keys); }
    keys.add(hex);
  }

  function keysForTab(tabId: number): string[] {
    return [...(keysByTab.get(tabId) ?? [])];
  }

  function videoResourcesByTab(tabId: number): Array<{ url: string; mime: string; capturedAt: number }> {
    return cache.resourcesForTab(tabId)
      .filter((r) => isCatCatchMedia(fileExtension(filenameFromUrl(r.url)), r.mime))
      .map((r) => ({ url: r.url, mime: r.mime, capturedAt: r.capturedAt }));
  }

  return {
    addKey,
    buildPopupStateData,
    captureNetworkResource,
    capturePageResource,
    currentTabId,
    downloadPageMedia,
    enrich: (...args: Parameters<typeof cache.enrich>) => cache.enrich(...args),
    flushState,
    headersForUrl: (url: string, fallbackReferer?: string) => cache.headersForUrl(url, fallbackReferer),
    loadPersistentState,
    mergeResources,
    onNavigationCommitted,
    onRedirected: (details: chrome.webRequest.OnBeforeRedirectDetails) =>
      cache.setRedirect(details.url, details.redirectUrl),
    onRequestHeaders,
    onTabRemoved,
    probeManifest,
    refreshActiveTabFromBrowser,
    releaseAllMediaAccess,
    removeResources,
    routeBrowserDownload,
    saveProbeResult,
    sendResource,
    setLastActiveTab,
    setMediaAccess,
    thumbnailSnapshot: () => cache.thumbnailSnapshot(),
    videoResourcesByTab,
  };
}
