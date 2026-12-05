import type {
  AdvancedFeatureKey,
  MediaAction,
  MediaMetaPatch,
  PopupState,
  PopupView,
  ScannedImage,
  TaskAction,
} from "./types";

// Event-driven unidirectional push over chrome.runtime.connect({ name: "popup" }).
export type PopupPortMessage = { type: "set_view"; view: PopupView };

export type PopupEvent =
  | { type: "state"; patch: Partial<PopupState>; thumbnails?: Record<string, string> }
  | { type: "thumbnail"; id: string; dataUrl: string }
  | { type: "wake" };

// One-shot commands over chrome.runtime.sendMessage; state updates arrive via PopupEvent.
export type PopupCommand =
  | { type: "popup_set_token"; token: string }
  | { type: "popup_set_server_url"; serverUrl: string }
  | { type: "popup_refresh_connection" }
  | { type: "popup_set_take_downloads"; enabled: boolean }
  | { type: "popup_set_media_button"; enabled: boolean }
  | { type: "popup_set_media_index"; tabId: number; index: number }
  | { type: "popup_request_pairing" }
  | { type: "popup_task_action"; taskId: string; action: TaskAction }
  | { type: "popup_send_resource"; resourceId: string; variantUrl?: string }
  | { type: "popup_merge_resources"; resourceIds: string[] }
  | { type: "popup_remove_resources"; resourceIds: string[] }
  | { type: "popup_probe_manifest"; resourceId: string }
  | { type: "popup_media_access"; resourceId: string; enabled: boolean }
  | { type: "popup_save_probe_result"; resourceId: string; patch?: MediaMetaPatch; error?: string }
  | { type: "popup_toggle_feature"; feature: AdvancedFeatureKey; tabId: number }
  | { type: "popup_media_action"; action: MediaAction; value?: number | boolean }
  | { type: "popup_send_images"; images: ScannedImage[]; pageUrl: string };
