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
export const MEDIA_BUTTON_STYLE_KEY = "mediaButtonStyle";

export type DesktopConnectionState =
  | "missing_token"
  | "connecting"
  | "authenticating"
  | "connected"
  | "unauthorized"
  | "disconnected";

export type ResourceKind = "video" | "audio" | "pdf" | "image" | "archive" | "document" | "spreadsheet" | "other";
export type TrackComposition = "video_only" | "audio_only" | "muxed";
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

export interface MediaMetaPatch {
  mime?: string;
  trackComposition?: TrackComposition;
  duration?: number;
  videoWidth?: number;
  videoHeight?: number;
  isLive?: boolean;
  thumbnailDataUrl?: string;
  mediaLabel?: string;
  isStreamPart?: boolean;
  variants?: StreamVariant[];
}

export interface Resource {
  id: string;
  tabId: number;
  url: string;
  pageTitle: string;
  pageUrl: string;
  filename: string;
  mime: string;
  trackComposition?: TrackComposition;
  size: number;
  supportsRange: boolean;
  requestHeaders: Record<string, string>;
  capturedAt: number;
  sentToDesktopAt?: number;
  duration?: number;
  videoWidth?: number;
  videoHeight?: number;
  isLive?: boolean;
  sessionId?: string;
  thumbnailId?: string;
  mediaLabel?: string;
  isStreamPart?: boolean;
  variants?: StreamVariant[];
  isProbed?: boolean;
  probeError?: string;
}

// Popup list projection: strips raw requestHeaders/Cookie and internal sessionId.
export type PopupResource = Omit<Resource, "requestHeaders" | "sessionId"> & {
  pairedAudioId?: string;
};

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
  currentResources: PopupResource[];
  otherResources: PopupResource[];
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
  isDrafted?: boolean;
  message?: string;
  taskId?: string;
  playbackState?: MediaPlaybackState;
}
