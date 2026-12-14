import {isCatCatchM3u8, isCatCatchMedia, isCatCatchMpd} from "../shared/cat-catch";
import {readMediaHead} from "../shared/media-head";
import type {
  CommandResult,
  MediaPatch,
  ResourceCollectionState,
  ResourceData,
  ResourceScope,
  Selection,
  SendMode,
} from "../shared/types";
import {buildCookieHeader, toCanonicalUrl, toFileExtension, toHost, toMimeFromUrl, toUrlFilename} from "../shared/url";
import {
  isCapturableResource,
  mergeBlockReason,
  Resource,
  type ResourceInput,
  sortResourcesForMerge,
  TabResources,
  taskTitleForResources,
  toCaptureFilename,
  type TabResourcesData,
} from "../models/resource";
import {
  BRIDGE_HEADER_SNAPSHOTS_KEY,
  BRIDGE_LAST_ACTIVE_TAB_KEY,
  BRIDGE_REDIRECTS_KEY,
  BRIDGE_RESOURCE_CACHE_KEY,
  BRIDGE_THUMBNAILS_KEY,
  HEADER_EXPIRATION_MS,
  HEADER_PERSIST_DEBOUNCE_MS,
  HEADER_SNAPSHOT_LIMIT,
  MEDIA_ACCESS_RULE_ID_BASE,
  RESOURCE_LIMIT,
  RESOURCE_PERSIST_DEBOUNCE_MS,
  THUMBNAIL_LIMIT,
  THUMBNAIL_MAX_BYTES,
} from "./constants";
import {findTab, loadSessionState, queryTabs, saveSessionState} from "./chrome-helpers";
import type {CreateTaskRequest} from "./desktop-bridge";

const MEDIA_ACCESS_HEADERS = ["referer", "origin", "cookie", "user-agent", "authorization"] as const;
const MANIFEST_PROBE_TIMEOUT_MS = 12_000;
const HTTP_URL_RE = /^https?:/i;

// Gated CDNs use custom auth headers (x-nd-auth, ...) that no allowlist can enumerate, so only drop ones that break desktop requests.
const HEADER_BLOCKLIST = new Set([
  "range", "if-range", "if-match", "if-none-match", "if-modified-since", "if-unmodified-since",
  "content-length", "content-type", "accept-encoding", "host", "connection", "keep-alive",
  "transfer-encoding", "te", "trailer", "upgrade", "expect",
  "proxy-authorization", "proxy-connection", "alt-used", "purpose", "sec-purpose",
]);

interface HeaderSnapshot {
  url: string;
  host: string;
  headers: Record<string, string>;
  capturedAt: number;
  tabId: number | null;
  canUseRange: boolean;
  size: number;
  hasRequestHeaders: boolean;
  requestCookie?: string;
  mime?: string;
  filename?: string;
}

type ResourceBridgeOptions = {
  sendDesktopRequest: (request: CreateTaskRequest) => Promise<CommandResult>;
  onChanged?: () => void;
  onThumbnailAdded?: (id: string, dataUrl: string) => void;
};

function toAllowedHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const name = key.trim().toLowerCase();
    const text = value.trim();
    if (name && text && !HEADER_BLOCKLIST.has(name)) {
      result[name] = text;
    }
  }
  return result;
}

function toBasename(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) { return ""; }
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function toOrigin(url: string): string {
  try { return new URL(url).origin; } catch { return ""; }
}

function isExtensionTab(tab: chrome.tabs.Tab | null | undefined): boolean {
  return /^chrome-extension:|^moz-extension:/i.test(tab?.url || tab?.pendingUrl || "");
}

function parseResponseMeta(headers: chrome.webRequest.HttpHeader[] | undefined): {
  size: number;
  mime: string;
  filename: string;
  canUseRange: boolean;
  cookie: string;
} {
  let contentLength = 0;
  let contentRange = 0;
  let mime = "";
  let filename = "";
  let canUseRange = false;
  const cookies: string[] = [];

  for (const header of headers ?? []) {
    const name = (header.name ?? "").toLowerCase();
    const value = (header.value ?? "").trim();
    if (name === "content-length") {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed) && parsed > 0) { contentLength = parsed; }
    } else if (name === "content-type") {
      mime = value.split(";")[0]?.trim().toLowerCase() ?? "";
    } else if (name === "content-disposition") {
      const match = /filename\*\s*=\s*UTF-8''([^;]+)|filename\s*=\s*"?([^";]+)"?/i.exec(value);
      const raw = match?.[1] ?? match?.[2] ?? "";
      try { filename = toBasename(decodeURIComponent(raw)); } catch { filename = toBasename(raw); }
    } else if (name === "accept-ranges") {
      canUseRange ||= value.toLowerCase().includes("bytes");
    } else if (name === "content-range") {
      const parsed = Number.parseInt(value.split("/")[1] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) { contentRange = parsed; }
      canUseRange = true;
    } else if (name === "set-cookie") {
      const pair = value.split(";", 1)[0]?.trim() ?? "";
      const eq = pair.indexOf("=");
      if (eq > 0 && eq < pair.length - 1) { cookies.push(pair); }
    }
  }
  return { size: contentRange || contentLength, mime, filename, canUseRange, cookie: cookies.join("; ") };
}

export function createResourceBridge(options: ResourceBridgeOptions) {
  const { sendDesktopRequest, onChanged, onThumbnailAdded } = options;

  let extensionOrigin = "";
  let extensionHost = "";
  try {
    const parsed = new URL(chrome.runtime.getURL(""));
    extensionOrigin = parsed.origin;
    extensionHost = parsed.host;
  } catch { /* non-extension test runtime */ }

  const tabs = new Map<number, TabResources>();
  const headerSnapshotsByUrl = new Map<string, HeaderSnapshot>();
  const redirectsByUrl = new Map<string, string>();
  const thumbnailMap = new Map<string, string>();
  let thumbnailBytes = 0;

  const mediaAccessRules = new Map<string, { ruleId: number; refs: number; ready: Promise<boolean> }>();
  let nextMediaAccessRuleId = MEDIA_ACCESS_RULE_ID_BASE;

  let resourcePersistTimer: ReturnType<typeof setTimeout> | null = null;
  let headerPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let isLoaded = false;
  let lastActiveTabId: number | null = null;

  function toFinalUrl(url: string): string {
    let current = toCanonicalUrl(url);
    if (!current) { return url; }
    for (let i = 0; i < 10; i += 1) {
      const next = redirectsByUrl.get(current);
      if (!next || next === current) { break; }
      current = next;
    }
    return current;
  }

  function tabForId(tabId: number): TabResources {
    let tab = tabs.get(tabId);
    if (!tab) {
      tab = new TabResources(tabId, toFinalUrl);
      tabs.set(tabId, tab);
    }
    return tab;
  }

  function clearExpiredHeaders(): void {
    const cutoff = Date.now() - HEADER_EXPIRATION_MS;
    for (const [url, snapshot] of headerSnapshotsByUrl) {
      if (snapshot.capturedAt >= cutoff) { break; }
      headerSnapshotsByUrl.delete(url);
    }
  }

  function thumbnails(): Record<string, string> {
    return Object.fromEntries(thumbnailMap);
  }

  function buildResourceWrites(): Record<string, unknown> {
    const snapshot: Record<string, TabResourcesData> = {};
    for (const [tabId, tab] of tabs) {
      if (!tab.isEmpty) {
        snapshot[String(tabId)] = tab.toData();
      }
    }
    return {
      [BRIDGE_RESOURCE_CACHE_KEY]: snapshot,
      [BRIDGE_REDIRECTS_KEY]: Object.fromEntries(redirectsByUrl),
      [BRIDGE_THUMBNAILS_KEY]: thumbnails(),
    };
  }

  function buildHeaderWrites(): Record<string, unknown> {
    clearExpiredHeaders();
    return { [BRIDGE_HEADER_SNAPSHOTS_KEY]: [...headerSnapshotsByUrl.values()] };
  }

  function scheduleResourceSave(): void {
    if (resourcePersistTimer !== null) { return; }
    resourcePersistTimer = setTimeout(() => {
      resourcePersistTimer = null;
      void saveSessionState(buildResourceWrites());
    }, RESOURCE_PERSIST_DEBOUNCE_MS);
  }

  function scheduleHeaderSave(): void {
    if (headerPersistTimer !== null) { return; }
    headerPersistTimer = setTimeout(() => {
      headerPersistTimer = null;
      void saveSessionState(buildHeaderWrites());
    }, HEADER_PERSIST_DEBOUNCE_MS);
  }

  function onResourcesChanged(): void {
    scheduleResourceSave();
    onChanged?.();
  }

  async function flush(): Promise<void> {
    const writes: Record<string, unknown> = {};
    if (resourcePersistTimer !== null) {
      clearTimeout(resourcePersistTimer);
      resourcePersistTimer = null;
      Object.assign(writes, buildResourceWrites());
    }
    if (headerPersistTimer !== null) {
      clearTimeout(headerPersistTimer);
      headerPersistTimer = null;
      Object.assign(writes, buildHeaderWrites());
    }
    if (Object.keys(writes).length > 0) {
      await saveSessionState(writes);
    }
  }

  function addThumbnail(id: string, dataUrl: string): void {
    if (!id || !dataUrl || dataUrl.length > THUMBNAIL_MAX_BYTES) { return; }
    const prev = thumbnailMap.get(id);
    if (prev !== undefined) {
      thumbnailBytes -= prev.length;
      thumbnailMap.delete(id);
    }
    thumbnailMap.set(id, dataUrl);
    thumbnailBytes += dataUrl.length;
    while (thumbnailMap.size > THUMBNAIL_LIMIT || thumbnailBytes > THUMBNAIL_MAX_BYTES) {
      const oldest = thumbnailMap.entries().next().value;
      if (!oldest) { break; }
      thumbnailMap.delete(oldest[0]);
      thumbnailBytes -= oldest[1].length;
    }
  }

  function saveThumbnailFromPatch(patch: MediaPatch): MediaPatch {
    const dataUrl = patch.thumbnailDataUrl;
    if (!dataUrl) { return patch; }
    const rest: MediaPatch = { ...patch };
    delete rest.thumbnailDataUrl;
    if (dataUrl.length > THUMBNAIL_MAX_BYTES) { return rest; }

    let hash = 0x811c9dc5;
    for (let i = 0; i < dataUrl.length; i += 1) {
      hash = Math.imul(hash ^ dataUrl.charCodeAt(i), 0x01000193);
    }
    const id = `${(hash >>> 0).toString(16)}-${dataUrl.length}`;
    const isNew = !thumbnailMap.has(id);
    addThumbnail(id, dataUrl);
    if (isNew) {
      scheduleResourceSave();
      onThumbnailAdded?.(id, dataUrl);
    }
    return { ...rest, thumbnailId: id };
  }

  async function load(): Promise<void> {
    const state = await loadSessionState<{
      [BRIDGE_RESOURCE_CACHE_KEY]: Record<string, TabResourcesData | ResourceData[]>;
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

    redirectsByUrl.clear();
    for (const [from, to] of Object.entries(state[BRIDGE_REDIRECTS_KEY] ?? {})) {
      const normFrom = toCanonicalUrl(from);
      const normTo = toCanonicalUrl(to);
      if (normFrom && normTo && normFrom !== normTo) {
        redirectsByUrl.set(normFrom, normTo);
      }
    }
    while (redirectsByUrl.size > RESOURCE_LIMIT) {
      redirectsByUrl.delete(redirectsByUrl.keys().next().value!);
    }

    headerSnapshotsByUrl.clear();
    const sortedHeaders = [...(state[BRIDGE_HEADER_SNAPSHOTS_KEY] ?? [])]
      .filter((entry) => Boolean(entry?.url))
      .sort((a, b) => a.capturedAt - b.capturedAt)
      .slice(-HEADER_SNAPSHOT_LIMIT);
    for (const entry of sortedHeaders) {
      headerSnapshotsByUrl.set(entry.url, {
        ...entry,
        host: entry.host || toHost(entry.url),
        headers: toAllowedHeaders(entry.headers),
        tabId: entry.tabId ?? null,
        canUseRange: Boolean(entry.canUseRange),
        size: entry.size ?? 0,
        hasRequestHeaders: Boolean(entry.hasRequestHeaders),
      });
    }
    clearExpiredHeaders();

    thumbnailMap.clear();
    thumbnailBytes = 0;
    for (const [id, dataUrl] of Object.entries(state[BRIDGE_THUMBNAILS_KEY] ?? {})) {
      addThumbnail(id, dataUrl);
    }

    tabs.clear();
    for (const [tabIdText, raw] of Object.entries(state[BRIDGE_RESOURCE_CACHE_KEY] ?? {})) {
      const tabId = Number(tabIdText);
      if (!Number.isInteger(tabId) || tabId <= 0 || !raw) { continue; }
      const rawItems = Array.isArray(raw) ? raw : (raw.resources ?? []);
      const resources = rawItems.map((item) => ({
        ...item,
        requestHeaders: toAllowedHeaders(item.requestHeaders),
      }));
      const restored = TabResources.fromData(
        Array.isArray(raw) ? { tabId, resources } : { tabId, resources, keys: raw.keys },
        toFinalUrl,
      );
      if (!restored.isEmpty) {
        tabs.set(tabId, restored);
      }
    }

    if (lastActiveTabId === null) {
      lastActiveTabId = Number(state[BRIDGE_LAST_ACTIVE_TAB_KEY] ?? 0) || null;
    }
    isLoaded = true;
  }

  function clear(tabId?: number, isRemoved = false): number {
    if (isRemoved && tabId != null && lastActiveTabId === tabId) {
      void setLastActiveTab(null);
    }
    const targets = tabId != null ? [tabs.get(tabId)] : [...tabs.values()];
    let count = 0;
    let hasChanged = false;
    for (const tab of targets) {
      if (!tab) { continue; }
      count += tab.size;
      hasChanged ||= !tab.isEmpty;
      tabs.delete(tab.tabId);
    }
    if (hasChanged) { onResourcesChanged(); }
    return count;
  }

  function headerSnapshotByUrl(url: string): HeaderSnapshot | null {
    clearExpiredHeaders();
    return headerSnapshotsByUrl.get(url) ?? headerSnapshotsByUrl.get(toCanonicalUrl(url)) ?? null;
  }

  // Direct URL snapshot wins for non-cookie headers; cookies merge with the freshest same-host
  // snapshot so auth/WAF cookies set on a sibling URL propagate across requests.
  function headersByUrl(url: string, fallbackReferer = ""): Record<string, string> {
    const direct = headerSnapshotByUrl(url);
    let freshest: HeaderSnapshot | null = null;
    const host = toHost(url);
    if (host) {
      for (const candidate of headerSnapshotsByUrl.values()) {
        if (candidate.headers.cookie && candidate.host === host && (!freshest || candidate.capturedAt >= freshest.capturedAt)) {
          freshest = candidate;
        }
      }
    }
    const headers: Record<string, string> = { ...(direct?.headers ?? freshest?.headers ?? {}) };
    const cookie = buildCookieHeader(direct?.headers.cookie, freshest?.headers.cookie);
    if (cookie) { headers.cookie = cookie; }
    if (fallbackReferer && !direct?.hasRequestHeaders) { headers.referer = fallbackReferer; }
    return headers;
  }

  function setHeaderSnapshot(
    url: string,
    headers: Record<string, string>,
    tabId: number | null,
    canUseRange: boolean,
    size = 0,
    hasRequestHeaders = false,
    mime = "",
    filename = "",
  ): void {
    const existing = headerSnapshotsByUrl.get(url);
    const mergedHeaders: Record<string, string> = { ...existing?.headers, ...headers };
    const cookie = buildCookieHeader(existing?.headers.cookie, headers.cookie);
    if (cookie) { mergedHeaders.cookie = cookie; }
    const mergedRange = canUseRange || Boolean(existing?.canUseRange);
    const mergedSize = Math.max(0, size) || existing?.size || 0;
    const mergedHasReq = hasRequestHeaders || Boolean(existing?.hasRequestHeaders);
    const mergedMime = mime || existing?.mime || "";
    const mergedFilename = filename || existing?.filename || "";
    if (!mergedHasReq && Object.keys(mergedHeaders).length === 0 && !mergedRange && !mergedSize && !mergedMime && !mergedFilename) {
      return;
    }

    headerSnapshotsByUrl.delete(url);
    headerSnapshotsByUrl.set(url, {
      url,
      host: existing?.host || toHost(url),
      headers: mergedHeaders,
      capturedAt: Date.now(),
      tabId: tabId ?? existing?.tabId ?? null,
      canUseRange: mergedRange,
      size: mergedSize,
      hasRequestHeaders: mergedHasReq,
      requestCookie: hasRequestHeaders ? (headers.cookie ?? "") : existing?.requestCookie,
      ...(mergedMime ? { mime: mergedMime } : {}),
      ...(mergedFilename ? { filename: mergedFilename } : {}),
    });
    while (headerSnapshotsByUrl.size > HEADER_SNAPSHOT_LIMIT) {
      headerSnapshotsByUrl.delete(headerSnapshotsByUrl.keys().next().value!);
    }

    if (hasRequestHeaders) {
      const observed = headersByUrl(url);
      let hasUpdated = false;
      for (const tab of tabs.values()) {
        if (tab.setHeaders(url, observed, mergedRange)) { hasUpdated = true; }
      }
      if (hasUpdated) { onResourcesChanged(); }
    }
    scheduleHeaderSave();
  }

  function resourceById(id: string): Resource | null {
    const colon = id.indexOf(":");
    if (colon > 0) {
      const tabId = Number(id.slice(0, colon));
      if (Number.isInteger(tabId) && tabId > 0) {
        const hit = tabs.get(tabId)?.resourceById(id);
        if (hit) { return hit; }
      }
    }
    for (const tab of tabs.values()) {
      const hit = tab.resourceById(id);
      if (hit) { return hit; }
    }
    return null;
  }

  function resourceByUrl(url: string, tabId?: number): Resource | null {
    if (tabId != null) {
      return tabs.get(tabId)?.resourceByUrl(url) ?? null;
    }
    let best: Resource | null = null;
    for (const tab of tabs.values()) {
      const hit = tab.resourceByUrl(url);
      if (hit && (!best || hit.capturedAt > best.capturedAt)) { best = hit; }
    }
    return best;
  }

  async function setLastActiveTab(tabId: number | null): Promise<void> {
    if (lastActiveTabId === tabId) { return; }
    lastActiveTabId = tabId;
    await saveSessionState({ [BRIDGE_LAST_ACTIVE_TAB_KEY]: lastActiveTabId ?? 0 });
  }

  async function refreshActiveTabFromBrowser(): Promise<number | null> {
    const [activeTab] = await queryTabs({ active: true, currentWindow: true });
    if (activeTab && !isExtensionTab(activeTab)) {
      const tabId = activeTab.id ?? null;
      await setLastActiveTab(tabId);
      return tabId;
    }
    if (lastActiveTabId != null) {
      const previous = await findTab(lastActiveTabId);
      if (previous?.id && !isExtensionTab(previous)) {
        return previous.id;
      }
      await setLastActiveTab(null);
    }
    return null;
  }

  async function currentTabId(preferredTabId: number | null = null): Promise<number | null> {
    if (preferredTabId != null) {
      const preferred = await findTab(preferredTabId);
      if (preferred?.id && !isExtensionTab(preferred)) {
        await setLastActiveTab(preferred.id);
        return preferred.id;
      }
    }
    return refreshActiveTabFromBrowser();
  }

  async function tabIdByPageUrl(pageUrl: string): Promise<number | null> {
    const normalized = toCanonicalUrl(pageUrl);
    if (!normalized) { return null; }
    const allTabs = await queryTabs({});
    for (const tab of allTabs) {
      if (!tab.id || !tab.url) { continue; }
      const tabUrl = toCanonicalUrl(tab.url);
      if (tabUrl && (tabUrl === normalized || tabUrl.startsWith(normalized) || normalized.startsWith(tabUrl))) {
        return tab.id;
      }
    }
    const origin = toOrigin(normalized);
    if (!origin) { return null; }
    return allTabs.find((tab) => Boolean(tab.id && tab.url && toOrigin(tab.url) === origin))?.id ?? null;
  }

  async function tabIdForPageMessage(sender: chrome.runtime.MessageSender, href?: string): Promise<number | null> {
    if (sender.tab?.id) {
      if (sender.tab.active) { await setLastActiveTab(sender.tab.id); }
      return sender.tab.id;
    }
    const trimmed = href?.trim() ?? "";
    if (trimmed) {
      const matched = await tabIdByPageUrl(trimmed);
      if (matched != null) { return matched; }
    }
    return currentTabId();
  }

  function addResource(
    tabId: number,
    input: Omit<ResourceInput, "tabId" | "requestHeaders" | "size" | "canUseRange"> & {
      size?: number;
      canUseRange?: boolean;
      extraHeaders?: Record<string, string>;
    },
  ): Resource {
    const { extraHeaders, ...rest } = input;
    const snapshot = headerSnapshotByUrl(rest.url);
    const isObserved = Boolean(snapshot?.hasRequestHeaders);
    const requestHeaders = isObserved
      ? headersByUrl(rest.url)
      : { ...extraHeaders, ...headersByUrl(rest.url, extraHeaders?.referer || rest.pageUrl) };
    const resource = tabForId(tabId).add(
      {
        ...rest,
        tabId,
        size: rest.size || snapshot?.size || 0,
        canUseRange: Boolean(rest.canUseRange || snapshot?.canUseRange),
        requestHeaders,
      },
      isObserved,
    );
    onResourcesChanged();
    return resource;
  }

  function onRequestHeaders(details: chrome.webRequest.OnSendHeadersDetails): void {
    if (extensionOrigin && details.initiator === extensionOrigin) { return; }
    const headers: Record<string, string> = {};
    let canUseRange = false;
    for (const header of details.requestHeaders ?? []) {
      const name = (header.name ?? "").trim().toLowerCase();
      const value = (header.value ?? "").trim();
      if (!name || !value) { continue; }
      if (name === "range" && value.toLowerCase().startsWith("bytes=")) {
        canUseRange = true;
      } else if (!HEADER_BLOCKLIST.has(name)) {
        headers[name] = value;
      }
    }
    setHeaderSnapshot(details.url, headers, details.tabId > 0 ? details.tabId : lastActiveTabId, canUseRange, 0, true);
  }

  function onRedirected(details: chrome.webRequest.OnBeforeRedirectDetails): void {
    if (extensionOrigin && details.initiator === extensionOrigin) { return; }
    const from = toCanonicalUrl(details.url);
    const to = toCanonicalUrl(details.redirectUrl);
    if (!from || !to || from === to) { return; }
    const hasChanged = redirectsByUrl.get(from) !== to;
    redirectsByUrl.delete(from);
    redirectsByUrl.set(from, to);
    if (redirectsByUrl.size > RESOURCE_LIMIT) {
      redirectsByUrl.delete(redirectsByUrl.keys().next().value!);
    }
    for (const tab of tabs.values()) { tab.onRedirect(from, to); }
    if (hasChanged) { onResourcesChanged(); }
  }

  async function onResponseStarted(details: chrome.webRequest.OnResponseStartedDetails): Promise<void> {
    if (extensionOrigin && details.initiator === extensionOrigin) { return; }
    const meta = parseResponseMeta(details.responseHeaders);
    if (details.statusCode >= 400 || meta.mime === "text/html" || meta.mime === "application/xhtml+xml") { return; }
    meta.mime = toMimeFromUrl(details.url) || meta.mime;
    const canUseRange = meta.canUseRange || details.statusCode === 206;
    if (HTTP_URL_RE.test(details.url) && (meta.cookie || canUseRange || meta.size > 0 || meta.mime || meta.filename)) {
      setHeaderSnapshot(
        details.url,
        meta.cookie ? { cookie: meta.cookie } : {},
        details.tabId > 0 ? details.tabId : lastActiveTabId,
        canUseRange,
        meta.size,
        false,
        meta.mime,
        meta.filename,
      );
    }

    const ext = toFileExtension(meta.filename || toUrlFilename(details.url));
    if (!HTTP_URL_RE.test(details.url) || (details.type !== "media" && !isCapturableResource(ext, meta.mime))) { return; }

    const initiator = details.initiator && details.initiator !== "null" ? details.initiator : "";
    const tabId = details.tabId > 0
      ? details.tabId
      : (headerSnapshotByUrl(details.url)?.tabId ?? (await tabIdByPageUrl(initiator)) ?? (await currentTabId()));
    if (!tabId) { return; }
    const tab = await findTab(tabId);
    addResource(tabId, {
      url: details.url,
      pageUrl: initiator || tab?.url || "",
      pageTitle: tab?.title ?? "",
      filename: meta.filename || toBasename(toUrlFilename(details.url)) || "resource",
      mime: meta.mime,
      size: meta.size,
      canUseRange,
    });
  }

  async function addFromPage(
    sender: chrome.runtime.MessageSender,
    input: { url: string; href?: string; filename?: string; mime?: string; ext?: string; requestHeaders?: Record<string, string> },
  ): Promise<void> {
    const tabId = await tabIdForPageMessage(sender, input.href);
    if (!tabId || !/^(https?:|blob:)/i.test(input.url)) { return; }
    const tab = await findTab(tabId);
    addResource(tabId, {
      url: input.url,
      pageUrl: input.href || tab?.url || "",
      pageTitle: tab?.title ?? "",
      filename: toCaptureFilename(input),
      mime: input.mime?.toLowerCase() || toMimeFromUrl(input.url),
      extraHeaders: toAllowedHeaders(input.requestHeaders),
    });
  }

  function update(
    tabId: number | undefined,
    tracks: ReadonlyArray<{ url: string; mime?: string }>,
    patch: MediaPatch,
  ): void {
    const applied = saveThumbnailFromPatch(patch);
    let hasChanged = false;
    if (tabId != null && tabId > 0) {
      hasChanged = tabForId(tabId).update(tracks, applied);
    } else {
      for (const tab of tabs.values()) {
        const hasMatch = tracks.some((t) => tab.resourceByUrl(t.url) !== null)
          || (applied.partUrls?.some((u) => tab.resourceByUrl(u) !== null) ?? false);
        if (hasMatch && tab.update(tracks, applied)) { hasChanged = true; }
      }
    }
    if (hasChanged) { onResourcesChanged(); }
  }

  function addKey(tabId: number, base64Key: string): void {
    if (tabId <= 0) { return; }
    try {
      const bytes = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
      if (bytes.length !== 16 && bytes.length !== 32) { return; }
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      tabForId(tabId).addKey(hex);
      scheduleResourceSave();
    } catch { /* ignore invalid base64 */ }
  }

  function setResourcesSent(targets: ReadonlyArray<{ tabId: number; id: string }>): void {
    let hasChanged = false;
    for (const target of targets) {
      if (tabs.get(target.tabId)?.setSent([target.id])) { hasChanged = true; }
    }
    if (hasChanged) { onResourcesChanged(); }
  }

  async function sendDesktopTask(
    request: CreateTaskRequest,
    sentTargets: ReadonlyArray<{ tabId: number; id: string }>,
    successKey?: string,
    errorKey = "errorSendFailed",
  ): Promise<CommandResult> {
    try {
      const result = await sendDesktopRequest(request);
      if (result.ok) {
        setResourcesSent(sentTargets);
        return successKey ? { ...result, message: result.message || chrome.i18n.getMessage(successKey) } : result;
      }
      return result;
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : chrome.i18n.getMessage(errorKey) };
    }
  }

  function sendHttpResource(resource: Resource, markSentId = resource.id): Promise<CommandResult> {
    const keys = tabs.get(resource.tabId)?.keys() ?? [];
    return sendDesktopTask(
      {
        type: "create_task",
        source: "resource",
        title: taskTitleForResources([resource]),
        payload: {
          url: resource.url,
          headers: resource.requestHeaders,
          filename: resource.toTaskName(),
          size: resource.size,
          supportsRange: resource.canUseRange,
          ...(keys.length > 0 ? { decryptionKeys: keys } : {}),
        },
      },
      [{ tabId: resource.tabId, id: markSentId }],
      "resourceSentToDesktop",
    );
  }

  function sendMergePair(pair: readonly Resource[]): Promise<CommandResult> {
    return sendDesktopTask(
      {
        type: "create_task",
        source: "resource_merge",
        title: taskTitleForResources(pair, "merged-media"),
        payload: {
          resources: pair.map((r) => ({
            url: r.url,
            filename: r.toTaskName(),
            mime: r.mime,
            size: r.size,
            headers: r.requestHeaders,
            pageTitle: r.pageTitle,
            supportsRange: r.canUseRange,
          })),
        },
      },
      pair.map((r) => ({ tabId: r.tabId, id: r.id })),
      "mergeTaskSentToDesktop",
      "errorMergeFailed",
    );
  }

  async function sendSingleById(id: string, variantUrl?: string): Promise<CommandResult> {
    const resource = resourceById(id);
    if (!resource) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }

    if (variantUrl) {
      const variantHeaders = headersByUrl(variantUrl);
      const requestHeaders = headerSnapshotByUrl(variantUrl)?.hasRequestHeaders
        ? variantHeaders
        : { ...resource.requestHeaders, ...variantHeaders };
      const variant = resource.variants.find((item) => item.url === variantUrl);
      const variantExt = toFileExtension(toUrlFilename(variantUrl));
      const isParentMpd = isCatCatchMpd(resource.fileExtension, resource.mime);
      const isNonManifestMedia = Boolean(variantExt) && !/^\d+$/.test(variantExt) && !isCatCatchM3u8(variantExt) && !isCatCatchMpd(variantExt);
      const fallbackMime = isParentMpd || (resource.isManifest && isNonManifestMedia) ? "" : resource.mime;
      const variantResource = new Resource({
        tabId: resource.tabId,
        url: variantUrl,
        pageUrl: resource.pageUrl,
        pageTitle: resource.pageTitle,
        filename: toUrlFilename(variantUrl) || resource.filename,
        mime: variant?.mime || toMimeFromUrl(variantUrl) || fallbackMime,
        size: 0,
        canUseRange: resource.canUseRange,
        requestHeaders,
        mediaLabel: resource.mediaLabel,
      });
      return sendHttpResource(variantResource, resource.id);
    }

    if (resource.url.startsWith("blob:")) {
      if (!chrome.downloads?.download) {
        return { ok: false, message: chrome.i18n.getMessage("errorSendFailed") };
      }
      return new Promise<CommandResult>((resolve) => {
        chrome.downloads.download({ url: resource.url, filename: resource.toTaskName() }, (downloadId) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, message: lastError.message || chrome.i18n.getMessage("errorSendFailed") });
            return;
          }
          if (typeof downloadId !== "number") {
            resolve({ ok: false, message: chrome.i18n.getMessage("errorBrowserNoDownloadId") });
            return;
          }
          setResourcesSent([{ tabId: resource.tabId, id: resource.id }]);
          resolve({ ok: true, message: chrome.i18n.getMessage("resourceSentToBrowser") });
        });
      }).catch((error: unknown) => ({
        ok: false,
        message: error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed"),
      }));
    }

    return sendHttpResource(resource);
  }

  async function send(
    ids: readonly string[],
    sendOptions?: { mode?: SendMode; variantUrl?: string },
  ): Promise<CommandResult> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }

    const mode: SendMode = sendOptions?.variantUrl ? "single" : (sendOptions?.mode ?? "auto");
    if (mode === "merge") {
      const resources = uniqueIds.map((id) => resourceById(id)).filter((r): r is Resource => r !== null);
      if (mergeBlockReason(resources) !== null) {
        return { ok: false, message: chrome.i18n.getMessage("errorResourcesNotMergeable") };
      }
      return sendMergePair(sortResourcesForMerge(resources));
    }

    if (uniqueIds.length === 1) {
      return sendSingleById(uniqueIds[0], sendOptions?.variantUrl);
    }

    const tasks: Array<Promise<CommandResult>> = [];
    const mergedVideoIds = new Set<string>();
    const consumedAudioIds = new Set<string>();
    if (mode === "auto") {
      const touchedTabIds = new Set<number>();
      for (const id of uniqueIds) {
        const tabId = resourceById(id)?.tabId;
        if (tabId != null && !touchedTabIds.has(tabId)) {
          touchedTabIds.add(tabId);
          tabs.get(tabId)?.toPopupData();
        }
      }

      const idSet = new Set(uniqueIds);
      for (const id of uniqueIds) {
        const res = resourceById(id);
        const audio = res?.pairedAudio;
        if (res && audio && !mergedVideoIds.has(res.id) && idSet.has(audio.id) && mergeBlockReason([res, audio]) === null) {
          mergedVideoIds.add(res.id);
          consumedAudioIds.add(audio.id);
          tasks.push(sendMergePair(sortResourcesForMerge([res, audio])));
        }
      }
    }
    for (const id of uniqueIds) {
      if (!mergedVideoIds.has(id) && !consumedAudioIds.has(id)) {
        tasks.push(sendSingleById(id));
      }
    }

    const results = await Promise.all(tasks);
    const okCount = results.filter((r) => r.ok).length;
    const failedCount = results.length - okCount;
    if (failedCount === 0) {
      return { ok: true, message: chrome.i18n.getMessage("resourcesSentSummary", [String(okCount)]) };
    }
    if (okCount === 0) {
      return { ok: false, message: chrome.i18n.getMessage("errorSendResourcesFailed", [String(failedCount)]) };
    }
    return { ok: false, isPartial: true, message: chrome.i18n.getMessage("resourcesSentPartial", [String(okCount), String(failedCount)]) };
  }

  async function sendPageMedia(
    sender: chrome.runtime.MessageSender,
    input: { selection: Selection; href: string; title: string; mediaLabel?: string },
  ): Promise<CommandResult> {
    const tabId = await tabIdForPageMessage(sender, input.href);
    if (!tabId) {
      return { ok: false, message: chrome.i18n.getMessage("errorNoActiveTab") };
    }
    const selection = input.selection;
    if (!selection || typeof selection !== "object") {
      return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") };
    }

    function addSelectionResource(rawUrl: string): Resource {
      const tab = tabForId(tabId!);
      const url = toFinalUrl(rawUrl) || rawUrl;
      const existing = tab.resourceByUrl(url);
      if (existing) {
        if (input.mediaLabel && tab.update([{ url: existing.url }], { mediaLabel: input.mediaLabel })) {
          onResourcesChanged();
        }
        return existing;
      }
      const snapshot = headerSnapshotByUrl(url);
      return addResource(tabId!, {
        url,
        pageUrl: input.href || "",
        pageTitle: input.title || sender.tab?.title || "",
        filename: snapshot?.filename || toBasename(toUrlFilename(url)) || "resource",
        mime: toMimeFromUrl(url) || snapshot?.mime || "",
        mediaLabel: input.mediaLabel,
      });
    }

    if (selection.kind === "single" || selection.kind === "stream") {
      if (!selection.url) { return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") }; }
      return sendHttpResource(addSelectionResource(selection.url));
    }
    if (selection.kind === "merge") {
      if (!selection.video || !selection.audio) { return { ok: false, message: chrome.i18n.getMessage("errorInvalidMergeRequest") }; }
      return sendMergePair([addSelectionResource(selection.video), addSelectionResource(selection.audio)]);
    }
    if (selection.kind === "external") {
      if (!selection.pageUrl) { return { ok: false, message: chrome.i18n.getMessage("errorInvalidDownloadRequest") }; }
      return sendDesktopTask(
        {
          type: "create_task",
          source: "page_media",
          title: "",
          payload: {
            url: selection.pageUrl,
            pageUrl: input.href || selection.pageUrl,
            pageTitle: input.title || "",
            headers: headersByUrl(selection.pageUrl),
          },
        },
        [],
      );
    }
    return { ok: false, message: chrome.i18n.getMessage("errorUnknownDownloadType") };
  }

  async function routeBrowserDownload(item: chrome.downloads.DownloadItem): Promise<CommandResult | null> {
    const finalUrl = item.finalUrl || item.url;
    const matched = resourceByUrl(finalUrl) ?? resourceByUrl(item.url);
    const filename = toBasename(item.filename)
      || toBasename(matched?.filename ?? "")
      || toBasename(toUrlFilename(finalUrl))
      || "resource";
    const snapshot = headerSnapshotByUrl(finalUrl) ?? headerSnapshotByUrl(item.url);
    const headers = headersByUrl(finalUrl, item.referrer);
    // A browser request can contain same-name cookies for different paths; preserve its exact header.
    const requestCookie = headerSnapshotByUrl(finalUrl)?.requestCookie;
    if (requestCookie !== undefined) {
      if (requestCookie) { headers.cookie = requestCookie; }
      else { delete headers.cookie; }
    }
    try {
      return await sendDesktopRequest({
        type: "create_task",
        source: "download",
        title: filename,
        payload: {
          url: finalUrl,
          headers,
          filename,
          size: typeof item.totalBytes === "number" && item.totalBytes > 0
            ? item.totalBytes
            : matched?.size || snapshot?.size || 0,
          supportsRange: Boolean(matched?.canUseRange || snapshot?.canUseRange || item.canResume === true),
        },
      });
    } catch {
      return null;
    }
  }

  function remove(filter: {
    ids?: readonly string[];
    scope?: ResourceScope;
    activeTabId?: number | null;
    isSentOnly?: boolean;
  }): number {
    let removed = 0;
    if (filter.ids !== undefined) {
      for (const [tabId, tab] of tabs) {
        const count = tab.remove(filter.ids, true);
        if (count > 0) {
          removed += count;
          if (tab.isEmpty) { tabs.delete(tabId); }
        }
      }
      if (removed > 0) { onResourcesChanged(); }
      return removed;
    }

    for (const [tabId, tab] of tabs) {
      if (filter.scope === "current" && tabId !== filter.activeTabId) { continue; }
      if (filter.scope === "other" && tabId === filter.activeTabId) { continue; }
      removed += filter.isSentOnly ? tab.clearSent() : tab.clear();
      if (tab.isEmpty) { tabs.delete(tabId); }
    }
    if (removed > 0) { onResourcesChanged(); }
    return removed;
  }

  async function openMediaAccess(ids: readonly string[]): Promise<boolean> {
    if (!chrome.declarativeNetRequest?.updateSessionRules) { return false; }
    const itemByKey = new Map<string, Resource | null>();
    for (const rawId of ids) {
      if (!rawId) { continue; }
      const resource = resourceById(rawId);
      const key = resource?.id ?? rawId;
      if (itemByKey.has(key)) { continue; }
      if (!mediaAccessRules.has(key) && (!resource || !HTTP_URL_RE.test(resource.url) || !toHost(resource.url))) {
        return false;
      }
      itemByKey.set(key, resource);
    }
    if (itemByKey.size === 0) { return false; }

    const readies: Array<Promise<boolean>> = [];
    const incrementedKeys: string[] = [];
    const addedKeys: Array<{ key: string; ruleId: number }> = [];
    const addRules: chrome.declarativeNetRequest.Rule[] = [];

    for (const [key, resource] of itemByKey) {
      const existing = mediaAccessRules.get(key);
      if (existing) {
        existing.refs += 1;
        incrementedKeys.push(key);
        readies.push(existing.ready);
        continue;
      }
      const res = resource!;
      const ruleId = nextMediaAccessRuleId++;
      const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [];
      for (const name of MEDIA_ACCESS_HEADERS) {
        const value = res.requestHeaders[name];
        if (value) { requestHeaders.push({ header: name, operation: "set", value }); }
      }
      addedKeys.push({ key, ruleId });
      addRules.push({
        id: ruleId,
        action: {
          type: "modifyHeaders",
          ...(requestHeaders.length > 0 ? { requestHeaders } : {}),
          responseHeaders: [{ header: "Access-Control-Allow-Origin", operation: "set", value: "*" }],
        },
        condition: {
          ...(extensionHost ? { initiatorDomains: [extensionHost] } : {}),
          resourceTypes: ["media", "xmlhttprequest"],
          ...(res.url.length <= 1024 && !res.url.includes("|")
            ? { urlFilter: res.url }
            : { requestDomains: [toHost(res.url)] }),
        },
      });
    }

    if (addRules.length > 0) {
      const batchReady = chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: addRules.map((r) => r.id),
        addRules,
      }).then(() => true, () => {
        for (const { key, ruleId } of addedKeys) {
          if (mediaAccessRules.get(key)?.ruleId === ruleId) { mediaAccessRules.delete(key); }
        }
        return false;
      });
      for (const { key, ruleId } of addedKeys) {
        mediaAccessRules.set(key, { ruleId, refs: 1, ready: batchReady });
      }
      readies.push(batchReady);
    }

    const outcomes = await Promise.all(readies);
    if (!outcomes.every(Boolean)) {
      if (incrementedKeys.length > 0) {
        await closeMediaAccess(incrementedKeys);
      }
      return false;
    }
    return true;
  }

  async function closeMediaAccess(ids?: readonly string[]): Promise<void> {
    if (!chrome.declarativeNetRequest?.updateSessionRules || mediaAccessRules.size === 0) { return; }
    let removedEntries: Array<{ ruleId: number; ready: Promise<boolean> }> = [];
    if (ids === undefined) {
      removedEntries = [...mediaAccessRules.values()];
      mediaAccessRules.clear();
    } else {
      const targetKeys = new Set<string>();
      for (const rawId of ids) {
        if (!rawId) { continue; }
        targetKeys.add(mediaAccessRules.has(rawId) ? rawId : (resourceById(rawId)?.id ?? rawId));
      }
      for (const key of targetKeys) {
        const existing = mediaAccessRules.get(key);
        if (existing && --existing.refs <= 0) {
          mediaAccessRules.delete(key);
          removedEntries.push(existing);
        }
      }
    }
    if (removedEntries.length > 0) {
      await Promise.allSettled(removedEntries.map((entry) => entry.ready));
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: removedEntries.map((e) => e.ruleId) }).catch(() => {});
    }
  }

  async function probe(id: string, patch?: MediaPatch): Promise<CommandResult> {
    const resource = resourceById(id);
    if (!resource) {
      return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") };
    }

    if (patch !== undefined) {
      const tab = tabs.get(resource.tabId);
      if (!tab) { return { ok: false, message: chrome.i18n.getMessage("errorResourceNotFound") }; }
      const isAudio = (!resource.hasVideo && (resource.hasAudio || resource.kind === "audio"))
        || (patch.hasAudio === true && !patch.hasVideo);
      const applied = isAudio
        ? { ...patch, thumbnailDataUrl: undefined, thumbnailId: undefined }
        : saveThumbnailFromPatch(patch);
      tab.setProbed(resource.id, applied);
      onResourcesChanged();
      return { ok: true };
    }

    await openMediaAccess([resource.id]);
    let parsedPatch: MediaPatch | undefined;
    try {
      const response = await fetch(resource.url, { signal: AbortSignal.timeout(MANIFEST_PROBE_TIMEOUT_MS) });
      if (!response.ok) {
        return { ok: false, message: `HTTP ${response.status}` };
      }
      parsedPatch = await readMediaHead(response, { url: response.url || resource.url, status: response.status });
      return parsedPatch ? { ok: true } : { ok: false, message: "Unsupported manifest" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (tabs.get(resource.tabId)?.setProbed(resource.id, parsedPatch)) {
        onResourcesChanged();
      }
      await closeMediaAccess([resource.id]);
    }
  }

  function buildPopupStateData(activeTabId: number | null, activeTab: chrome.tabs.Tab | null) {
    let resourceState: ResourceCollectionState = "ready";
    if (!isLoaded) {
      resourceState = "restoring";
    } else if (!activeTab?.url || !HTTP_URL_RE.test(activeTab.url)) {
      resourceState = "unavailable";
    }

    const currentResources = activeTabId != null ? (tabs.get(activeTabId)?.toPopupData() ?? []) : [];
    const otherResources: ResourceData[] = [];
    for (const [tabId, tab] of tabs) {
      if (tabId !== activeTabId) {
        otherResources.push(...tab.toPopupData());
      }
    }
    otherResources.sort((a, b) => b.capturedAt - a.capturedAt);

    return {
      resourceState,
      currentResources,
      otherResources,
      activePageDomain: toHost(activeTab?.url ?? ""),
    };
  }

  function videoUrlsByTab(tabId: number): Array<{ url: string; mime: string; capturedAt: number }> {
    const tab = tabs.get(tabId);
    if (!tab) { return []; }
    return tab.resources()
      .filter((r) => isCatCatchMedia(r.fileExtension, r.mime))
      .map((r) => ({ url: r.url, mime: r.toAttributionMime(), capturedAt: r.capturedAt }));
  }

  return {
    load,
    flush,
    clear,
    onRequestHeaders,
    onRedirected,
    onResponseStarted,
    addFromPage,
    update,
    addKey,
    send,
    sendPageMedia,
    routeBrowserDownload,
    remove,
    probe,
    openMediaAccess,
    closeMediaAccess,
    buildPopupStateData,
    currentTabId,
    setLastActiveTab,
    refreshActiveTabFromBrowser,
    headersByUrl,
    thumbnails,
    videoUrlsByTab,
    resourceById,
    resourceByUrl,
  };
}
