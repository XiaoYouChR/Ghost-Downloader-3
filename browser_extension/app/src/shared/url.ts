import {isCatCatchMedia} from "./cat-catch";

const BILIBILI_CID_RE = /\/upgcxcode\/\d+\/\d+\/(\d+)\//i;

export function toHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function toUrlFilename(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
  } catch {
    return "";
  }
}

export function toFileExtension(name: string): string {
  const dotIndex = name.lastIndexOf(".");
  return dotIndex < 0 ? "" : name.slice(dotIndex + 1).toLowerCase();
}

export function toCanonicalUrl(url: string): string {
  if (!url) {
    return "";
  }
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.split("#", 1)[0];
  }
}

export function toMimeFromUrl(url: string): string {
  try {
    const mime = new URL(url).searchParams.get("mime_type")?.replace(/_/g, "/").toLowerCase() ?? "";
    return isCatCatchMedia("", mime) ? mime : "";
  } catch {
    return "";
  }
}

export function assetKeyByUrl(url: string): string {
  if (url.includes("/media-video-") || url.includes("/media-audio-")) {
    try {
      const params = new URL(url).searchParams;
      const vid = params.get("__vid") || params.get("video_id");
      if (vid) {
        return `douyin:${vid}`;
      }
    } catch {
      return "";
    }
  }
  if (url.includes("efg=")) {
    try {
      const efg = new URL(url).searchParams.get("efg");
      if (efg) {
        const id = (JSON.parse(atob(efg)) as { xpv_asset_id?: unknown })?.xpv_asset_id;
        if ((typeof id === "string" && id) || typeof id === "number") {
          return `ig:${id}`;
        }
      }
    } catch {}
  }
  const biliMatch = BILIBILI_CID_RE.exec(url);
  if (biliMatch?.[1]) {
    return `bili:${biliMatch[1]}`;
  }
  return "";
}

export function buildCookieHeader(base: string | undefined, override: string | undefined): string {
  if (!base) { return override ?? ""; }
  if (!override) { return base; }
  const cookies = new Map<string, string>();
  for (const source of [base, override]) {
    for (const part of source.split(";")) {
      const pair = part.trim();
      const eq = pair.indexOf("=");
      if (eq > 0) {
        cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }
  return Array.from(cookies, ([name, value]) => `${name}=${value}`).join("; ");
}
