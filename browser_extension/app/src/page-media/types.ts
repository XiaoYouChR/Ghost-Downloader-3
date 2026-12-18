import type {MediaFormKind, MediaPatch, Selection} from "../shared/types";

export type {Selection};
export type VideoSessionFormKind = MediaFormKind;

export type VideoSessionState =
  | "inert"
  | "armed"
  | "ready"
  | "waiting"
  | "resolving"
  | "dispatched"
  | "failed"
  | "refused";

export type AttributionTier = 0 | 1 | 2 | 3 | "mse";

// Metadata about one Attributed URL within a session; the URL itself is the map key.
export type AttributedUrlMeta = {
  contentType: string;
  capturedAt: number;
  tier: AttributionTier;
  isLockedByMse: boolean;
  isMaster?: boolean;
  // The background saw it fetched after the session's element started loading.
  isFetchedInSession?: boolean;
};

export type MseAttributionSignal =
  | { kind: "mse_objecturl"; mediaSourceId: string; objectUrl: string }
  | { kind: "mse_source_buffer_added"; mediaSourceId: string; mimeType: string }
  | { kind: "mse_buffer_appended"; mediaSourceId: string; mimeType: string }
  | { kind: "mse_buffer_matched"; mediaSourceId: string; mimeType: string; urls: string[] }
  | { kind: "request_completed"; url: string; contentType: string }
  | { kind: "media_head_parsed"; url: string; patch: MediaPatch };

export type VideoSession = {
  id: string;
  elementRef: WeakRef<HTMLMediaElement>;
  src: string;
  // performance.now() when the element first had a source.
  startedAt: number;
  state: VideoSessionState;
  // performance.now() at bindFeed; strategies filter capturedAt >= lastBoundAt.
  lastBoundAt: number;
  hasMetadata: boolean;
  attributedUrls: Map<string, AttributedUrlMeta>;
  mimeTypes: Set<string>;
  sourceUrlsByMime: Map<string, string[]>;
  idHints: Set<string>;
  formKind: VideoSessionFormKind;
  frameCaptureState: "idle" | "queued" | "black" | "done";
  pendingThumbnail?: string;
  mediaLabel?: string;
  onResolveState?: (state: VideoSessionState, reason: string) => void;
};

export type Resolution =
  | { kind: "selection"; selection: Selection; mediaLabel?: string }
  | { kind: "pending"; reason: string }
  | { kind: "refused"; message: string };
