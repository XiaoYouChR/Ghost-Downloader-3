import type {MediaAction, MediaItemOption, MediaPlaybackState} from "../shared/types";
import {toUrlFilename} from "../shared/url";
import {MAIN_FRAME_ID} from "./constants";
import {sendMessageToTab, type TabMessageResult} from "./chrome-helpers";

export type RawMediaState = {
  count: number;
  src?: string[];
  currentTime?: number;
  duration?: number;
  time?: number;
  volume?: number;
  paused?: boolean;
  loop?: boolean;
  speed?: number;
  muted?: boolean;
};

export type MediaPanelState = {
  mediaItems: MediaItemOption[];
  mediaPlaybackState: MediaPlaybackState;
};

// Merging tabId, index, and playbackState into one snapshot prevents toggle_play from
// pairing a newly selected index with isPaused from a previously polled video.
type MediaSnapshot = {
  tabId: number;
  index: number;
  playbackState: MediaPlaybackState;
};

function buildEmptyPanelState(message: string): MediaPanelState {
  return {
    mediaItems: [],
    mediaPlaybackState: {
      isAvailable: false,
      message,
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
  };
}

function buildMediaItems(srcList: string[], count: number): MediaItemOption[] {
  const items: MediaItemOption[] = [];
  for (let index = 0; index < count; index += 1) {
    const src = srcList[index] ?? `media-${index + 1}`;
    const text = toUrlFilename(src) || src.split("/").pop() || src;
    items.push({
      index,
      label: text.length <= 48 ? text : `${text.slice(0, 45)}...`,
    });
  }
  return items;
}

function toFailureMessage(result: TabMessageResult<unknown>): string {
  switch (result.status) {
    case "no_receiver":
      return chrome.i18n.getMessage("mediaBridgeNotReady");
    case "runtime_error":
      return result.message || chrome.i18n.getMessage("errorReadMediaStateFailed");
    case "no_response":
      return chrome.i18n.getMessage("noMediaStateResponse");
    default:
      return chrome.i18n.getMessage("pageNoControllableMedia");
  }
}

function buildPlaybackState(tabId: number, index: number, state: RawMediaState): MediaPlaybackState {
  return {
    isAvailable: true,
    message: "",
    tabId,
    mediaIndex: index,
    currentTime: Number(state.currentTime ?? 0),
    duration: Number(state.duration ?? 0),
    progress: Number(state.time ?? 0),
    volume: Number(state.volume ?? 1),
    isPaused: Boolean(state.paused ?? true),
    shouldLoop: Boolean(state.loop ?? false),
    isMuted: Boolean(state.muted ?? false),
    speed: Number(state.speed ?? 1),
  };
}

function requestMediaState(tabId: number, index: number): Promise<TabMessageResult<RawMediaState>> {
  return sendMessageToTab<RawMediaState>(tabId, { Message: "getVideoState", index }, { frameId: MAIN_FRAME_ID });
}

// Upstream cat-catch executes commands synchronously without calling sendResponse, so only
// no_receiver (content script absent) indicates a real failure.
async function sendMediaCommand(tabId: number, message: Record<string, unknown>): Promise<void> {
  const result = await sendMessageToTab<void>(tabId, message, { frameId: MAIN_FRAME_ID });
  if (result.status === "no_receiver") {
    throw new Error(chrome.i18n.getMessage("mediaBridgeNotReady"));
  }
}

function buildMediaMessage(
  action: MediaAction,
  value: number | boolean | undefined,
  snapshot: MediaSnapshot,
): Record<string, unknown> | null {
  const { index, playbackState } = snapshot;
  switch (action) {
    case "toggle_play":
      return { Message: playbackState.isPaused ? "play" : "pause", index };
    case "set_speed":
      return { Message: "speed", speed: Number(value ?? 1), index };
    case "pip":
      return { Message: "pip", index };
    case "screenshot":
      return { Message: "screenshot", index };
    case "toggle_loop":
      return { Message: "loop", action: Boolean(value), index };
    case "toggle_muted":
      return { Message: "muted", action: Boolean(value), index };
    case "set_volume":
      return { Message: "setVolume", volume: Number(value ?? 1), index };
    case "set_time":
      return { Message: "setTime", time: Number(value ?? 0), index };
    case "fullscreen":
      // Owned by the popup (needs window.close); the SW never receives this action.
      return null;
    default: {
      const exhaustive: never = action;
      void exhaustive;
      return null;
    }
  }
}

export interface MediaBridge {
  clear: (tabId: number) => void;
  onPlaybackEvent: (tabId: number, raw: RawMediaState & { index?: number }) => MediaPanelState | null;
  probe: (tabId: number | null) => Promise<MediaPanelState>;
  run: (action: MediaAction, value?: number | boolean) => Promise<MediaPlaybackState>;
  setIndex: (tabId: number, index: number) => void;
  setSubscription: (tabId: number | null, isEnabled: boolean) => void;
}

export function createMediaBridge(): MediaBridge {
  let mediaSnapshot: MediaSnapshot | null = null;
  let subscribedTabId: number | null = null;

  async function probe(tabId: number | null): Promise<MediaPanelState> {
    // Keep snapshot intact when popup is on another view so video selection persists on return.
    if (!tabId) {
      return buildEmptyPanelState(chrome.i18n.getMessage("noActiveTabForMedia"));
    }

    const preferredIndex = mediaSnapshot?.tabId === tabId ? Math.max(0, mediaSnapshot.index) : 0;
    const result = await requestMediaState(tabId, preferredIndex);
    const state = result.response;
    if (result.status !== "ok" || !state?.count) {
      mediaSnapshot = null;
      return buildEmptyPanelState(toFailureMessage(result));
    }

    const count = Number(state.count ?? 0);
    const mediaIndex = preferredIndex < count ? preferredIndex : 0;
    const playbackState = buildPlaybackState(tabId, mediaIndex, state);
    mediaSnapshot = { tabId, index: mediaIndex, playbackState };

    return {
      mediaItems: buildMediaItems(Array.isArray(state.src) ? state.src : [], count),
      mediaPlaybackState: playbackState,
    };
  }

  // Re-probe before commanding: the page's video list may have shrunk (making upstream
  // videoObj[index] throw) and toggle_play needs live isPaused rather than the last poll.
  async function run(action: MediaAction, value?: number | boolean): Promise<MediaPlaybackState> {
    if (!mediaSnapshot) {
      throw new Error(chrome.i18n.getMessage("noControllableMedia"));
    }

    const { tabId, index, playbackState: current } = mediaSnapshot;
    const latest = await requestMediaState(tabId, index);
    if (latest.status === "ok" && latest.response?.count) {
      mediaSnapshot = { tabId, index, playbackState: buildPlaybackState(tabId, index, latest.response) };
    }

    const message = buildMediaMessage(action, value, mediaSnapshot);
    if (!message) {
      return current;
    }

    if (action === "set_volume" && typeof value === "number" && value > 0 && mediaSnapshot.playbackState.isMuted) {
      await sendMediaCommand(tabId, { Message: "muted", action: false, index });
    }
    await sendMediaCommand(tabId, message);

    const optimistic = { ...mediaSnapshot.playbackState };
    switch (action) {
      case "toggle_play": optimistic.isPaused = !mediaSnapshot.playbackState.isPaused; break;
      case "set_speed": optimistic.speed = Number(value ?? 1); break;
      case "set_volume": optimistic.volume = Number(value ?? 1); optimistic.isMuted = false; break;
      case "set_time": optimistic.currentTime = Number(value ?? 0); break;
      case "toggle_loop": optimistic.shouldLoop = Boolean(value); break;
      case "toggle_muted": optimistic.isMuted = Boolean(value); break;
    }
    mediaSnapshot = { tabId, index, playbackState: optimistic };
    return optimistic;
  }

  function setSubscription(tabId: number | null, isEnabled: boolean): void {
    const nextTabId = isEnabled ? tabId : null;
    if (subscribedTabId === nextTabId) {
      return;
    }
    if (subscribedTabId !== null) {
      void sendMessageToTab(subscribedTabId, { type: "media_subscribe", enabled: false }, { frameId: MAIN_FRAME_ID });
    }
    subscribedTabId = nextTabId;
    if (nextTabId !== null) {
      void sendMessageToTab(nextTabId, { type: "media_subscribe", enabled: true }, { frameId: MAIN_FRAME_ID }).then((result) => {
        if (result.status !== "ok" && subscribedTabId === nextTabId) {
          subscribedTabId = null;
        }
      });
    }
  }

  function onPlaybackEvent(tabId: number, raw: RawMediaState & { index?: number }): MediaPanelState | null {
    if (subscribedTabId !== tabId) {
      return null;
    }
    const count = Number(raw.count ?? 0);
    if (count <= 0) {
      if (mediaSnapshot?.tabId === tabId) {
        mediaSnapshot = null;
      }
      return buildEmptyPanelState(chrome.i18n.getMessage("pageNoControllableMedia"));
    }

    const hasSelected = mediaSnapshot?.tabId === tabId && mediaSnapshot.index >= 0 && mediaSnapshot.index < count;
    const rawIndex = typeof raw.index === "number" && raw.index >= 0 && raw.index < count ? raw.index : null;
    if (hasSelected && rawIndex !== null && rawIndex !== mediaSnapshot!.index) {
      return null;
    }
    let mediaIndex = 0;
    if (rawIndex !== null) {
      mediaIndex = rawIndex;
    } else if (hasSelected && mediaSnapshot) {
      mediaIndex = mediaSnapshot.index;
    }

    const playbackState = buildPlaybackState(tabId, mediaIndex, raw);
    mediaSnapshot = { tabId, index: mediaIndex, playbackState };
    return {
      mediaItems: buildMediaItems(Array.isArray(raw.src) ? raw.src : [], count),
      mediaPlaybackState: playbackState,
    };
  }

  function setIndex(tabId: number, index: number): void {
    if (mediaSnapshot?.tabId === tabId) {
      mediaSnapshot.index = index;
      mediaSnapshot.playbackState.mediaIndex = index;
    }
  }

  function clear(tabId: number): void {
    if (subscribedTabId === tabId) {
      subscribedTabId = null;
    }
    if (mediaSnapshot?.tabId === tabId) {
      mediaSnapshot = null;
    }
  }

  return {
    clear,
    onPlaybackEvent,
    probe,
    run,
    setIndex,
    setSubscription,
  };
}
