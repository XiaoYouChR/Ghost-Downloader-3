import type {RefObject} from "react";
import {useCallback, useEffect, useRef, useState} from "react";

import type {Resource} from "../models/resource";
import type {PopupCommand} from "../shared/popup-protocol";
import {LIVE_DURATION, type CommandResult, type MediaPatch, type ResourceScope} from "../shared/types";

const PROBE_CONCURRENCY = 2;
const PROBE_TIMEOUT_MS = 12_000;
const AUDIO_DRIFT_THRESHOLD_S = 0.3;
const THUMBNAIL_MAX_WIDTH = 320;
const BLACK_FRAME_THRESHOLD = 12;
const SAMPLE_OFFSETS = [0.2, 0.5, 0.8];
const ABORT_SENTINEL = Symbol("probe_aborted");

function sendCommand(command: PopupCommand): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(command, (response: CommandResult) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message));
        return;
      }
      resolve(response ?? { ok: false, message: chrome.i18n.getMessage("errorBackgroundNotReady") });
    });
  });
}

async function openMedia(ids: string[]): Promise<void> {
  const result = await sendCommand({ type: "popup_open_media", ids });
  if (!result.ok) {
    throw new Error(result.message || chrome.i18n.getMessage("probeErrorMediaAccess"));
  }
}

function closeMedia(ids: string[]): void {
  void sendCommand({ type: "popup_close_media", ids }).catch(() => undefined);
}

function clearMediaElement(media: HTMLMediaElement): void {
  media.pause();
  media.removeAttribute("src");
  media.load();
}

function toMediaErrorMessage(error: MediaError | null): string {
  switch (error?.code) {
    case MediaError.MEDIA_ERR_NETWORK:
      return chrome.i18n.getMessage("probeErrorNetwork");
    case MediaError.MEDIA_ERR_DECODE:
      return chrome.i18n.getMessage("probeErrorDecode");
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return chrome.i18n.getMessage("probeErrorUnsupported");
    default:
      return error?.message || chrome.i18n.getMessage("probeErrorUnsupported");
  }
}

function waitMediaEvent(
  video: HTMLVideoElement,
  eventName: string,
  deadline: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(ABORT_SENTINEL);
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return Promise.reject(new Error(chrome.i18n.getMessage("probeErrorTimeout")));
  }

  return new Promise((resolve, reject) => {
    function cleanup(): void {
      window.clearTimeout(timer);
      video.removeEventListener(eventName, onDone);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    }
    function onDone(): void { cleanup(); resolve(); }
    function onError(): void { cleanup(); reject(new Error(toMediaErrorMessage(video.error))); }
    function onAbort(): void { cleanup(); reject(ABORT_SENTINEL); }

    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(chrome.i18n.getMessage("probeErrorTimeout")));
    }, remaining);

    video.addEventListener(eventName, onDone, { once: true });
    video.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isBlackFrame(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  for (const fy of SAMPLE_OFFSETS) {
    const y = Math.min(height - 1, Math.floor(height * fy));
    for (const fx of SAMPLE_OFFSETS) {
      const x = Math.min(width - 1, Math.floor(width * fx));
      const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
      if (Math.max(r, g, b) >= BLACK_FRAME_THRESHOLD) {
        return false;
      }
    }
  }
  return true;
}

async function probeThumbnail(
  video: HTMLVideoElement,
  deadline: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (video.videoWidth <= 0 || video.videoHeight <= 0) {
    return undefined;
  }

  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return undefined;
  }

  try {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      video.preload = "auto";
      await waitMediaEvent(video, "loadeddata", deadline, signal);
    }

    ctx.drawImage(video, 0, 0, width, height);
    if (isBlackFrame(ctx, width, height) && Number.isFinite(video.duration) && video.duration > 0.3) {
      video.currentTime = Math.min(1, video.duration * 0.1);
      await waitMediaEvent(video, "seeked", deadline, signal);
      ctx.drawImage(video, 0, 0, width, height);
    }
    const webp = canvas.toDataURL("image/webp", 0.78);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.78);
  } catch (error) {
    if (error === ABORT_SENTINEL || signal.aborted) {
      throw ABORT_SENTINEL;
    }
    return undefined;
  }
}

async function probeResource(resource: Resource, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return;
  }
  if (resource.isManifest) {
    await sendCommand({ type: "popup_probe_resource", id: resource.id }).catch(() => undefined);
    return;
  }

  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let isMediaOpened = false;
  try {
    await openMedia([resource.id]);
    isMediaOpened = true;
    if (signal.aborted) {
      return;
    }

    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    const patch: MediaPatch = {};
    try {
      video.src = resource.url;
      await waitMediaEvent(video, "loadedmetadata", deadline, signal);

      if (video.duration === Infinity) {
        patch.duration = LIVE_DURATION;
        patch.durationRank = 2;
      } else if (Number.isFinite(video.duration) && video.duration > 0) {
        patch.duration = video.duration;
        patch.durationRank = 2;
      }

      if (video.videoWidth === 0 && video.videoHeight === 0) {
        patch.mime = "audio/mp4";
        patch.hasVideo = false;
        patch.hasAudio = true;
      } else {
        patch.width = video.videoWidth;
        patch.height = video.videoHeight;
        const thumbnailDataUrl = await probeThumbnail(video, deadline, signal);
        if (thumbnailDataUrl) {
          patch.thumbnailDataUrl = thumbnailDataUrl;
        }
      }
    } finally {
      clearMediaElement(video);
    }

    if (signal.aborted) {
      return;
    }
    await sendCommand({ type: "popup_probe_resource", id: resource.id, patch });
  } catch (error) {
    if (error === ABORT_SENTINEL || signal.aborted) {
      return;
    }
    await sendCommand({ type: "popup_probe_resource", id: resource.id, patch: {} }).catch(() => undefined);
  } finally {
    if (isMediaOpened) {
      closeMedia([resource.id]);
    }
  }
}

export function useResourceProbe(
  scrollRootRef: RefObject<HTMLDivElement | null>,
  scope: ResourceScope,
  resources: readonly Resource[],
): ReadonlySet<string> {
  const [probingIds, setProbingIds] = useState<ReadonlySet<string>>(() => new Set());
  const resourceByIdRef = useRef(new Map<string, Resource>());
  resourceByIdRef.current = new Map(resources.map((resource) => [resource.id, resource]));

  const stateRef = useRef({
    queue: [] as string[],
    inFlight: new Map<string, AbortController>(),
    attempted: new Set<string>(),
  });

  const runQueue = useCallback((): void => {
    const state = stateRef.current;
    while (state.inFlight.size < PROBE_CONCURRENCY && state.queue.length > 0) {
      const id = state.queue.shift()!;
      if (state.attempted.has(id)) {
        continue;
      }
      const resource = resourceByIdRef.current.get(id);
      if (!resource?.canProbe) {
        continue;
      }
      state.attempted.add(id);
      const controller = new AbortController();
      state.inFlight.set(id, controller);
      setProbingIds((prev) => new Set(prev).add(id));

      void probeResource(resource, controller.signal).finally(() => {
        if (state.inFlight.get(id) !== controller) {
          return;
        }
        state.inFlight.delete(id);
        setProbingIds((prev) => {
          if (!prev.has(id)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        runQueue();
      });
    }
  }, []);

  useEffect(() => {
    const state = stateRef.current;
    return () => {
      state.queue.length = 0;
      for (const [id, controller] of state.inFlight) {
        controller.abort();
        state.attempted.delete(id);
      }
      state.inFlight.clear();
      setProbingIds((prev) => (prev.size === 0 ? prev : new Set()));
    };
  }, [scope]);

  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") {
      return;
    }
    const state = stateRef.current;
    state.queue.length = 0;

    const observer = new IntersectionObserver(
      (entries) => {
        let hasAdded = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const target = entry.target as HTMLElement;
          const id = target.dataset.probeId;
          observer.unobserve(target);
          if (!id || state.attempted.has(id) || state.queue.includes(id)) {
            continue;
          }
          state.queue.push(id);
          hasAdded = true;
        }
        if (hasAdded) {
          runQueue();
        }
      },
      { root, rootMargin: "160px 0px", threshold: 0.01 },
    );

    for (const el of root.querySelectorAll<HTMLElement>("[data-probe-id]")) {
      const id = el.dataset.probeId;
      if (id && !state.attempted.has(id)) {
        observer.observe(el);
      }
    }
    return () => observer.disconnect();
  }, [scrollRootRef, resources, scope, runQueue]);

  return probingIds;
}

export interface MediaPreviewHandle {
  setMuted(muted: boolean): void;
  unmount(): void;
}

export function mountMediaPreview(
  element: HTMLMediaElement,
  resource: Resource,
  options: {
    initialMuted?: boolean;
    onReady: () => void;
    onError: (reason: string) => void;
    onMutedChange?: (muted: boolean) => void;
  },
): MediaPreviewHandle {
  const pairedAudio = resource.kind === "video" ? resource.pairedAudio : null;
  const openedIds = pairedAudio ? [resource.id, pairedAudio.id] : [resource.id];
  const listeners = new AbortController();
  const listenerOpts = { signal: listeners.signal };

  let isUnmounted = false;
  let isMediaOpened = false;
  let isMuted = options.initialMuted ?? true;
  let audio: HTMLAudioElement | null = null;
  let lastVolume = element.volume;

  element.muted = Boolean(pairedAudio) || isMuted;

  function isPastAudioEnd(): boolean {
    return Boolean(
      audio && Number.isFinite(audio.duration) && audio.duration > 0 && element.currentTime >= audio.duration - 0.1,
    );
  }

  function syncAudioTime(force = false): boolean {
    if (!audio || audio.readyState < HTMLMediaElement.HAVE_METADATA) {
      return false;
    }
    if (isPastAudioEnd()) {
      audio.pause();
      return false;
    }
    if (force || Math.abs(audio.currentTime - element.currentTime) > AUDIO_DRIFT_THRESHOLD_S) {
      audio.currentTime = element.currentTime;
    }
    return true;
  }

  function syncAudioPlayback(): void {
    if (!audio || isMuted) {
      return;
    }
    if (isPastAudioEnd()) {
      audio.pause();
      return;
    }
    syncAudioTime();
    audio.playbackRate = element.playbackRate;
    audio.volume = element.volume;
    if (!element.paused && !element.ended) {
      void audio.play().catch(() => undefined);
    }
  }

  function mountPairedAudio(): void {
    if (!pairedAudio || audio || isUnmounted) {
      return;
    }
    const audioEl = document.createElement("audio");
    audioEl.preload = "auto";
    audioEl.volume = element.volume;
    audioEl.addEventListener("canplay", () => {
      if (!isMuted && audio === audioEl) {
        syncAudioPlayback();
      }
    }, listenerOpts);
    audioEl.addEventListener("error", () => {
      if (audio === audioEl) {
        audio = null;
        clearMediaElement(audioEl);
        isMuted = true;
        options.onMutedChange?.(true);
      }
    }, listenerOpts);
    audio = audioEl;

    if (isMediaOpened) {
      audioEl.src = pairedAudio.url;
      audioEl.load();
    }
  }

  function setMuted(muted: boolean): void {
    if (isUnmounted) {
      return;
    }
    isMuted = muted;
    if (!pairedAudio) {
      element.muted = muted;
      return;
    }
    if (muted) {
      if (audio) {
        audio.muted = true;
        audio.pause();
      }
      return;
    }
    if (!audio) {
      mountPairedAudio();
      return;
    }
    audio.muted = false;
    syncAudioPlayback();
  }

  element.addEventListener("canplay", () => options.onReady(), listenerOpts);
  element.addEventListener("error", () => {
    audio?.pause();
    options.onError(toMediaErrorMessage(element.error));
  }, listenerOpts);
  element.addEventListener("volumechange", () => {
    if (audio) {
      audio.volume = element.volume;
    }
    if (!pairedAudio) {
      if (element.muted !== isMuted) {
        isMuted = element.muted;
        options.onMutedChange?.(isMuted);
      }
      return;
    }
    const hasVolumeChanged = element.volume !== lastVolume;
    lastVolume = element.volume;
    if (!element.muted) {
      element.muted = true;
      const nextMuted = hasVolumeChanged && element.volume > 0 ? false : !isMuted;
      setMuted(nextMuted);
      options.onMutedChange?.(nextMuted);
    }
  }, listenerOpts);

  if (pairedAudio) {
    const pauseAudio = (): void => { audio?.pause(); };
    element.addEventListener("play", syncAudioPlayback, listenerOpts);
    element.addEventListener("playing", syncAudioPlayback, listenerOpts);
    element.addEventListener("pause", pauseAudio, listenerOpts);
    element.addEventListener("waiting", pauseAudio, listenerOpts);
    element.addEventListener("ended", pauseAudio, listenerOpts);
    element.addEventListener("seeked", () => {
      if (syncAudioTime(true) && !isMuted && !element.paused && !element.ended) {
        void audio?.play().catch(() => undefined);
      }
    }, listenerOpts);
    element.addEventListener("ratechange", () => {
      if (audio) {
        audio.playbackRate = element.playbackRate;
      }
    }, listenerOpts);
    element.addEventListener("timeupdate", () => {
      if (audio && !isMuted && !audio.paused) {
        syncAudioTime();
      }
    }, listenerOpts);

    if (!isMuted) {
      mountPairedAudio();
    }
  }

  void openMedia(openedIds)
    .then(() => {
      if (isUnmounted) {
        closeMedia(openedIds);
        return;
      }
      isMediaOpened = true;
      element.src = resource.url;
      element.load();
      if (audio && pairedAudio && !audio.getAttribute("src")) {
        audio.src = pairedAudio.url;
        audio.load();
      }
    })
    .catch((error) => {
      if (!isUnmounted) {
        options.onError(error instanceof Error ? error.message : chrome.i18n.getMessage("probeErrorMediaAccess"));
      }
    });

  return {
    setMuted,
    unmount(): void {
      if (isUnmounted) {
        return;
      }
      isUnmounted = true;
      listeners.abort();
      clearMediaElement(element);
      if (audio) {
        clearMediaElement(audio);
        audio = null;
      }
      if (isMediaOpened) {
        isMediaOpened = false;
        closeMedia(openedIds);
      }
    },
  };
}
