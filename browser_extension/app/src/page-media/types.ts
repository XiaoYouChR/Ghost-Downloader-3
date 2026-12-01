export type VideoSessionState =
  | "inert"
  | "armed"
  | "ready"
  | "waiting"
  | "resolving"
  | "dispatched"
  | "failed"
  | "refused";

// muxed = one SourceBuffer with A+V interleaved; dash = separate video/audio buffers.
export type VideoSessionFormKind = "muxed" | "dash" | "unknown";

export type AttributionTier = 0 | 1 | 2 | 3 | "mse";

// Metadata about one 归属 URL (Attributed URL) within a session; the URL itself is the map key.
export type AttributedUrlMeta = {
  contentType: string;
  capturedAt: number;
  tier: AttributionTier;
  lockedByMse: boolean;
  isMaster?: boolean;
};

export type MseAttributionSignal =
  | { kind: "douyin_probe_request"; token: string }
  | { kind: "douyin_probe_result"; token: string; work: DouyinWork | null }
  | { kind: "douyin_work"; work: DouyinWork }
  | { kind: "mse_objecturl"; mediaSourceId: string; objectUrl: string }
  | { kind: "mse_source_buffer_added"; mediaSourceId: string; mimeType: string }
  | { kind: "mse_buffer_appended"; mediaSourceId: string; mimeType: string }
  | { kind: "mse_buffer_matched"; mediaSourceId: string; mimeType: string; urls: string[] }
  | { kind: "request_completed"; url: string; contentType: string }
  | { kind: "media_duration"; url: string; duration: number }
  | { kind: "stream_detected"; url: string; isMaster: boolean };

export type VideoSession = {
  id: string;
  elementRef: WeakRef<HTMLMediaElement>;
  src: string;
  state: VideoSessionState;
  startedAt: number;
  // performance.now() at bindBlobToMediaSource; strategies filter capturedAt > lastBoundAt.
  lastBoundAt: number;
  attributedUrls: Map<string, AttributedUrlMeta>;
  mimeTypes: Set<string>;
  sourceUrlsByMime: Map<string, string[]>;
  mediaSourceIds: Set<string>;
  idHints: Set<string>;
  formKind: VideoSessionFormKind;
};

export type DouyinMuxedCandidate = {
  url: string;
  urls?: string[];
  width?: number;
  height?: number;
  bitrate?: number;
  codec?: string;
  format?: string;
  size?: number;
  isH265?: boolean;
  isBytevc1?: boolean;
};

export type DouyinWork = {
  awemeId: string;
  title: string;
  durationSec?: number;
  coverHints: string[];
  videoUriHints: string[];
  muxedCandidates: DouyinMuxedCandidate[];
  audioUrl?: string;
  coverUrl?: string;
};

export type Selection =
  | { kind: "single"; url: string; formKind: VideoSessionFormKind; title?: string; headers?: Record<string, string>; mime?: string }
  | { kind: "stream"; url: string }
  | { kind: "merge"; video: string; audio: string }
  // The page URL handed to the desktop's yt-dlp, which extracts the media itself (YouTube/SABR).
  | { kind: "external"; pageUrl: string };

export type DownloadOptionKind = "video" | "audio" | "cover";

export type DownloadOption = {
  readonly id: string;
  readonly kind: DownloadOptionKind;
  readonly label: string;
  readonly hasAudio?: boolean;
  readonly size?: number;
  readonly selection: Selection;
};

export type Resolution =
  | { kind: "selection"; selection: Selection; options?: ReadonlyArray<DownloadOption> }
  | { kind: "pending"; reason: string }
  | { kind: "refused"; message: string };
