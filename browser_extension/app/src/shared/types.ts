export const LIVE_DURATION = -1;
export const MEDIA_BUTTON_STYLE_KEY = "mediaButtonStyle";

export type PopupView = "tasks" | "resources" | "images" | "advanced" | "settings";
export type TaskAction = "toggle_pause" | "redownload" | "open_file" | "open_folder" | "cancel" | "remove" | "open_when_done";
export type MediaAction =
  | "toggle_play"
  | "set_speed"
  | "pip"
  | "screenshot"
  | "toggle_loop"
  | "toggle_muted"
  | "set_volume"
  | "set_time"
  | "fullscreen";
export type ThemePreference = "system" | "light" | "dark";
export type MediaButtonStyle = "standard" | "compact";
export type SendMode = "auto" | "single" | "merge";
export type MediaFormKind = "muxed" | "dash" | "unknown";

export type Selection =
  | { kind: "single"; url: string; formKind: MediaFormKind }
  | { kind: "stream"; url: string }
  | { kind: "merge"; video: string; audio: string }
  | { kind: "external"; pageUrl: string };

export type DesktopConnectionState =
  | "missing_token"
  | "connecting"
  | "authenticating"
  | "connected"
  | "unauthorized"
  | "disconnected";

export type ResourceKind = "video" | "audio" | "pdf" | "image" | "archive" | "document" | "spreadsheet" | "other";
export type ResourceSortField = "time" | "resolution" | "duration" | "size" | "name";
export type TaskSortField = "time" | "status" | "name" | "size";
export type SortDirection = "asc" | "desc";

export interface ResourceSort {
  field: ResourceSortField;
  direction: SortDirection;
}

export interface TaskSort {
  field: TaskSortField;
  direction: SortDirection;
}

export type ResourceScope = "current" | "other";
export type ResourceCollectionState = "restoring" | "ready" | "unavailable";

export type AdvancedFeatureKey =
  | "recorder"
  | "webrtc"
  | "recorder2"
  | "mobileUserAgent"
  | "search"
  | "catch";

export interface TaskSummary {
  taskId: string;
  name: string;
  status: string;
  progress: number;
  receivedBytes: number;
  fileSize: number;
  speed: number;
  createdAt: number;
  canPause: boolean;
  canOpenFile: boolean;
  canOpenFolder: boolean;
  shouldOpenWhenDone: boolean;
  fileExt: string;
  packName: string;
}

export interface StreamVariant {
  url: string;
  role: "video" | "audio";
  videoWidth?: number;
  videoHeight?: number;
  mime?: string;
  bandwidth?: number;
  label?: string;
}

export interface MediaPatch {
  mime?: string;
  hasVideo?: boolean;
  hasAudio?: boolean;
  codec?: string;
  width?: number;
  height?: number;
  duration?: number;
  durationRank?: 1 | 2;
  thumbnailDataUrl?: string;
  thumbnailId?: string;
  mediaLabel?: string;
  sessionId?: string;
  isMaster?: boolean;
  isStreamPart?: boolean;
  variants?: StreamVariant[];
  partUrls?: string[];
}

export interface ResourceData {
  id: string;
  tabId: number;
  url: string;
  pageUrl: string;
  pageTitle: string;
  filename: string;
  mediaLabel?: string;
  mime: string;
  hasVideo: boolean;
  hasAudio: boolean;
  codec: string;
  size: number;
  canUseRange: boolean;
  duration: number;
  durationRank?: 0 | 1 | 2;
  width: number;
  height: number;
  capturedAt: number;
  thumbnailId?: string;
  variants?: StreamVariant[];
  isStreamPart: boolean;
  isProbed: boolean;
  isSent: boolean;
  requestHeaders?: Record<string, string>;
  sessionId?: string;
  pairedAudioId?: string;
}

export interface FeatureStateMap {
  recorder: boolean;
  webrtc: boolean;
  recorder2: boolean;
  mobileUserAgent: boolean;
  search: boolean;
  catch: boolean;
}

export interface MediaItemOption {
  index: number;
  label: string;
}

export interface MediaPlaybackState {
  isAvailable: boolean;
  message: string;
  tabId: number | null;
  mediaIndex: number;
  currentTime: number;
  duration: number;
  progress: number;
  volume: number;
  isPaused: boolean;
  shouldLoop: boolean;
  isMuted: boolean;
  speed: number;
}

export interface PopupState {
  connectionState: DesktopConnectionState;
  connectionMessage: string;
  desktopVersion: string;
  token: string;
  serverUrl: string;
  shouldTakeDownloads: boolean;
  isMediaButtonEnabled: boolean;
  tasks: TaskSummary[];
  resourceState: ResourceCollectionState;
  currentResources: ResourceData[];
  otherResources: ResourceData[];
  tabId: number | null;
  activePageDomain: string;
  featureStates: FeatureStateMap;
  mediaItems: MediaItemOption[];
  mediaPlaybackState: MediaPlaybackState;
  pendingTaskCount: number;
}

export interface ScannedImage {
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  alt: string;
}

export interface CommandResult {
  ok: boolean;
  isPartial?: boolean;
  message?: string;
  taskId?: string;
  playbackState?: MediaPlaybackState;
}
