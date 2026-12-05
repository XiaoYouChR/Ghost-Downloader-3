import {installCatCatchBridge} from "./cat-catch-bridge";
import {startMediaAttribution} from "./page-media/attribution/attribution";
import {
  type BypassShortcut,
  DEFAULT_BYPASS_SHORTCUT,
  parseBypassShortcut,
} from "./shared/bypass-shortcut";
import {BYPASS_SHORTCUT_KEY} from "./shared/constants";

installCatCatchBridge();
startMediaAttribution();

const MEDIA_PLAYBACK_EVENTS = [
  "play",
  "pause",
  "ratechange",
  "volumechange",
  "ended",
  "loadedmetadata",
  "timeupdate",
] as const;

let isMediaSubscribed = false;
let lastSecondByElement = new WeakMap<HTMLMediaElement, number>();

function isHtmlMediaElement(target: EventTarget | null): target is HTMLMediaElement {
  const view = (target as Node | null)?.ownerDocument?.defaultView;
  const MediaCtor = view?.HTMLMediaElement ?? HTMLMediaElement;
  return target instanceof MediaCtor;
}

function mediaDocuments(): Document[] {
  const docs: Document[] = [document];
  for (const frame of document.querySelectorAll("iframe")) {
    try {
      if (frame.contentDocument) { docs.push(frame.contentDocument); }
    } catch { /* Cross-origin iframe. */ }
  }
  return docs;
}

function onMediaPlaybackEvent(event: Event): void {
  const target = event.target;
  if (!isHtmlMediaElement(target) || !target.currentSrc) { return; }
  const second = Math.floor(target.currentTime);
  if (event.type === "timeupdate" && lastSecondByElement.get(target) === second) { return; }
  lastSecondByElement.set(target, second);

  const mediaList = mediaDocuments().flatMap((doc) =>
    [...doc.querySelectorAll<HTMLMediaElement>("video, audio")].filter((el) => Boolean(el.currentSrc)),
  );
  const index = mediaList.indexOf(target);
  if (index < 0) { return; }

  const duration = Number.isFinite(target.duration) ? target.duration : 0;
  const currentTime = Number.isFinite(target.currentTime) ? target.currentTime : 0;
  try {
    chrome.runtime.sendMessage({
      type: "media_playback_event",
      count: mediaList.length,
      src: mediaList.map((el) => el.currentSrc),
      index,
      currentTime,
      duration,
      time: duration > 0 ? (currentTime / duration) * 100 : 0,
      volume: target.volume,
      paused: target.paused,
      loop: target.loop,
      muted: target.muted,
      speed: target.playbackRate,
    });
  } catch { /* Extension context invalidated. */ }
}

function setMediaSubscribed(isEnabled: boolean): void {
  if (isMediaSubscribed === isEnabled) { return; }
  isMediaSubscribed = isEnabled;
  lastSecondByElement = new WeakMap();
  for (const doc of mediaDocuments()) {
    for (const type of MEDIA_PLAYBACK_EVENTS) {
      if (isEnabled) {
        doc.addEventListener(type, onMediaPlaybackEvent, true);
      } else {
        doc.removeEventListener(type, onMediaPlaybackEvent, true);
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "media_subscribe" || window !== window.top) { return; }
  setMediaSubscribed(Boolean(message.enabled));
  sendResponse({ ok: true });
});

let bypassShortcut: BypassShortcut = DEFAULT_BYPASS_SHORTCUT;
let isBypassHeld = false;

chrome.storage.local.get({ [BYPASS_SHORTCUT_KEY]: null }, (result) => {
  bypassShortcut = parseBypassShortcut(result[BYPASS_SHORTCUT_KEY]);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[BYPASS_SHORTCUT_KEY]) {
    bypassShortcut = parseBypassShortcut(changes[BYPASS_SHORTCUT_KEY].newValue);
  }
});

function matchBypassShortcut(event: KeyboardEvent): boolean {
  return (
    bypassShortcut.ctrlKey === event.ctrlKey
    && bypassShortcut.altKey === event.altKey
    && bypassShortcut.shiftKey === event.shiftKey
    && bypassShortcut.metaKey === event.metaKey
    && (!bypassShortcut.code || event.code === bypassShortcut.code)
  );
}

function sendBypassState(isPressed: boolean): void {
  try {
    chrome.runtime.sendMessage({ type: "bypass_key_state", pressed: isPressed });
  } catch { /* Extension context invalidated. */ }
}

document.addEventListener("keydown", (event) => {
  if (!isBypassHeld && matchBypassShortcut(event)) {
    isBypassHeld = true;
    sendBypassState(true);
  }
}, true);

document.addEventListener("keyup", (event) => {
  if (!isBypassHeld) { return; }
  const isModifierReleased =
    (bypassShortcut.ctrlKey && !event.ctrlKey)
    || (bypassShortcut.altKey && !event.altKey)
    || (bypassShortcut.shiftKey && !event.shiftKey)
    || (bypassShortcut.metaKey && !event.metaKey);
  const isKeyReleased = bypassShortcut.code !== "" && event.code === bypassShortcut.code;
  if (isModifierReleased || isKeyReleased) {
    isBypassHeld = false;
    sendBypassState(false);
  }
}, true);

window.addEventListener("blur", () => {
  if (isBypassHeld) {
    isBypassHeld = false;
    sendBypassState(false);
  }
});
