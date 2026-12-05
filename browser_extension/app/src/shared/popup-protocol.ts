import type {
  AdvancedFeatureKey,
  MediaAction,
  MediaPatch,
  PopupState,
  PopupView,
  ResourceScope,
  ScannedImage,
  SendMode,
  TaskAction,
} from "./types";

export type PopupPortMessage = { type: "set_view"; view: PopupView };

export type PopupEvent =
  | { type: "state"; patch: Partial<PopupState>; thumbnails?: Record<string, string> }
  | { type: "thumbnail"; id: string; dataUrl: string }
  | { type: "wake" };

export type PopupCommand =
  | { type: "popup_set_token"; token: string }
  | { type: "popup_set_server_url"; serverUrl: string }
  | { type: "popup_refresh_connection" }
  | { type: "popup_request_pairing" }
  | { type: "popup_set_take_downloads"; enabled: boolean }
  | { type: "popup_set_media_button"; enabled: boolean }
  | { type: "popup_task_action"; taskIds: string[]; action: TaskAction }
  | { type: "popup_send_resources"; ids: string[]; mode?: SendMode; variantUrl?: string }
  | { type: "popup_remove_resources"; ids?: string[]; scope?: ResourceScope; isSentOnly?: boolean }
  | { type: "popup_probe_resource"; id: string; patch?: MediaPatch }
  | { type: "popup_open_media"; ids: string[] }
  | { type: "popup_close_media"; ids: string[] }
  | { type: "popup_send_images"; images: ScannedImage[]; pageUrl: string }
  | { type: "popup_toggle_feature"; feature: AdvancedFeatureKey; tabId: number }
  | { type: "popup_set_media_index"; tabId: number; index: number }
  | { type: "popup_media_action"; action: MediaAction; value?: number | boolean };
