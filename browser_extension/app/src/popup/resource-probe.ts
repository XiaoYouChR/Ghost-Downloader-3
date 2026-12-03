import type {PopupCommand} from "../shared/popup-protocol";
import type {CommandResult, MediaMetaPatch, PopupResource} from "../shared/types";
import {isManifestResource} from "../shared/utils";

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

function releaseMediaAccess(resourceId: string): void {
  void sendCommand({ type: "popup_media_access", resourceId, enabled: false }).catch(() => undefined);
}

function mediaErrorReason(error: MediaError | null): string {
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
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener(eventName, onDone);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onDone = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error(mediaErrorReason(video.error))); };
    const onAbort = () => { cleanup(); reject(ABORT_SENTINEL); };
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

async function captureThumbnail(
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

export async function probeResource(resource: PopupResource, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return;
  }

  if (isManifestResource(resource)) {
    await sendCommand({ type: "popup_probe_manifest", resourceId: resource.id }).catch(() => undefined);
    return;
  }

  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  let hasMediaAccess = false;
  try {
    const access = await sendCommand({ type: "popup_media_access", resourceId: resource.id, enabled: true });
    if (!access.ok) {
      throw new Error(access.message || chrome.i18n.getMessage("probeErrorMediaAccess"));
    }
    hasMediaAccess = true;
    if (signal.aborted) {
      return;
    }

    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    const patch: MediaMetaPatch = {};
    try {
      video.src = resource.url;
      await waitMediaEvent(video, "loadedmetadata", deadline, signal);

      if (video.duration === Infinity) {
        patch.isLive = true;
      } else if (Number.isFinite(video.duration) && video.duration > 0) {
        patch.duration = video.duration;
      }

      if (video.videoWidth === 0 && video.videoHeight === 0) {
        patch.mime = "audio/mp4";
        patch.trackComposition = "audio_only";
      } else {
        patch.videoWidth = video.videoWidth;
        patch.videoHeight = video.videoHeight;
        const thumbnailDataUrl = await captureThumbnail(video, deadline, signal);
        if (thumbnailDataUrl) {
          patch.thumbnailDataUrl = thumbnailDataUrl;
        }
      }
    } finally {
      video.removeAttribute("src");
      video.load();
    }

    if (signal.aborted) {
      return;
    }
    await sendCommand({ type: "popup_save_probe_result", resourceId: resource.id, patch });
  } catch (error) {
    if (error === ABORT_SENTINEL || signal.aborted) {
      return;
    }
    const reason = error instanceof Error ? error.message : chrome.i18n.getMessage("probeFailed");
    await sendCommand({ type: "popup_save_probe_result", resourceId: resource.id, error: reason }).catch(() => undefined);
  } finally {
    if (hasMediaAccess) {
      releaseMediaAccess(resource.id);
    }
  }
}

export interface PreviewMediaHandle {
  setMuted(muted: boolean): void;
  dispose(): void;
}

export function attachPreviewMedia(
  element: HTMLMediaElement,
  resource: PopupResource,
  options: {
    pairedAudio?: PopupResource;
    initialMuted?: boolean;
    onReady: () => void;
    onError: (reason: string) => void;
    onMutedChange?: (muted: boolean) => void;
  },
): PreviewMediaHandle {
  const { pairedAudio } = options;
  const listeners = new AbortController();
  const listenerOpts = { signal: listeners.signal };
  let disposed = false;
  let hasAccess = false;
  let hasAudioAccess = false;
  let isMuted = options.initialMuted ?? true;
  let audio: HTMLAudioElement | null = null;
  let lastVolume = element.volume;

  element.muted = Boolean(pairedAudio) || isMuted;

  const isPastAudioEnd = () => Boolean(
    audio && Number.isFinite(audio.duration) && audio.duration > 0 && element.currentTime >= audio.duration - 0.1,
  );

  const teardownPairedAudio = () => {
    const current = audio;
    audio = null;
    if (current) {
      current.pause();
      current.removeAttribute("src");
      current.load();
    }
    if (hasAudioAccess && pairedAudio) {
      hasAudioAccess = false;
      releaseMediaAccess(pairedAudio.id);
    }
    isMuted = true;
    if (!disposed) {
      options.onMutedChange?.(true);
    }
  };

  const syncAudioTime = (force = false): boolean => {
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
  };

  const syncAudioPlayback = () => {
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
  };

  const mountPairedAudio = () => {
    if (!pairedAudio || audio || disposed) {
      return;
    }
    const audioEl = document.createElement("audio");
    audioEl.preload = "auto";
    audioEl.muted = false;
    audioEl.volume = element.volume;
    audioEl.addEventListener("canplay", () => {
      if (!disposed && !isMuted && audio === audioEl) {
        syncAudioPlayback();
      }
    }, listenerOpts);
    audioEl.addEventListener("error", () => {
      if (audio === audioEl) {
        teardownPairedAudio();
      }
    }, listenerOpts);
    audio = audioEl;

    void sendCommand({ type: "popup_media_access", resourceId: pairedAudio.id, enabled: true })
      .then((result) => {
        if (!result.ok) {
          if (audio === audioEl) {
            teardownPairedAudio();
          }
          return;
        }
        if (disposed || audio !== audioEl) {
          releaseMediaAccess(pairedAudio.id);
          return;
        }
        hasAudioAccess = true;
        audioEl.src = pairedAudio.url;
        audioEl.load();
      })
      .catch(() => {
        if (audio === audioEl) {
          teardownPairedAudio();
        }
      });
  };

  const setMuted = (muted: boolean) => {
    if (disposed) {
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
  };

  element.addEventListener("canplay", () => {
    if (!disposed) {
      options.onReady();
    }
  }, listenerOpts);
  element.addEventListener("error", () => {
    if (!disposed) {
      audio?.pause();
      options.onError(mediaErrorReason(element.error));
    }
  }, listenerOpts);
  element.addEventListener("volumechange", () => {
    if (disposed) {
      return;
    }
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
    const volumeChanged = element.volume !== lastVolume;
    lastVolume = element.volume;
    if (!element.muted) {
      element.muted = true;
      const nextMuted = volumeChanged && element.volume > 0 ? false : !isMuted;
      setMuted(nextMuted);
      options.onMutedChange?.(nextMuted);
    }
  }, listenerOpts);

  if (pairedAudio) {
    const onPause = () => audio?.pause();
    element.addEventListener("play", syncAudioPlayback, listenerOpts);
    element.addEventListener("playing", syncAudioPlayback, listenerOpts);
    element.addEventListener("pause", onPause, listenerOpts);
    element.addEventListener("waiting", onPause, listenerOpts);
    element.addEventListener("ended", onPause, listenerOpts);
    element.addEventListener("seeked", () => {
      if (!syncAudioTime(true)) {
        return;
      }
      if (!isMuted && !element.paused && !element.ended) {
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

  void sendCommand({ type: "popup_media_access", resourceId: resource.id, enabled: true })
    .then((result) => {
      if (!result.ok) {
        if (!disposed) {
          options.onError(result.message || chrome.i18n.getMessage("probeErrorMediaAccess"));
        }
        return;
      }
      if (disposed) {
        releaseMediaAccess(resource.id);
        return;
      }
      hasAccess = true;
      element.src = resource.url;
      element.load();
    })
    .catch((error) => {
      if (!disposed) {
        options.onError(error instanceof Error ? error.message : chrome.i18n.getMessage("probeErrorMediaAccess"));
      }
    });

  return {
    setMuted,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      listeners.abort();
      element.pause();
      element.removeAttribute("src");
      element.load();
      teardownPairedAudio();
      if (hasAccess) {
        hasAccess = false;
        releaseMediaAccess(resource.id);
      }
    },
  };
}
