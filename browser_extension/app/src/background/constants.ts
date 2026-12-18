import type {AdvancedFeatureKey} from "../shared/types";

export {BYPASS_SHORTCUT_KEY, CANDIDATE_PORTS, DEFAULT_SERVER_URL} from "../shared/constants";

export const PROTOCOL_VERSION = 2;
export const RECONNECT_ALARM = "gd-reconnect";
export const RESOURCE_LIMIT = 120;
export const HEADER_SNAPSHOT_LIMIT = 80;
export const HEADER_EXPIRATION_MS = 2 * 60 * 1000;
export const RESOURCE_PERSIST_DEBOUNCE_MS = 400;
export const HEADER_PERSIST_DEBOUNCE_MS = 2000;
export const THUMBNAIL_LIMIT = 80;
export const THUMBNAIL_MAX_BYTES = 350 * 1024;
export const MEDIA_ACCESS_RULE_ID_BASE = 100_000;
export const MAIN_FRAME_ID = 0;

export const PAIR_TOKEN_KEY = "pairToken";
export const SERVER_URL_KEY = "desktopServerUrl";
export const SHOULD_AUTO_SELECT_PORT_KEY = "shouldAutoSelectPort";
export const SHOULD_TAKE_DOWNLOADS_KEY = "shouldTakeDownloads";
export const IS_MEDIA_BUTTON_ENABLED_KEY = "isMediaButtonEnabled";
export const MIN_TAKE_SIZE_KB_KEY = "minTakeSizeKB";
export const SHOULD_TAKE_UNKNOWN_SIZE_KEY = "shouldTakeUnknownSize";
export const SKIP_EXTENSIONS_KEY = "skipExtensions";
export const SKIP_DOMAINS_KEY = "skipDomains";
export const SHOULD_OPEN_POPUP_ON_SENT_KEY = "shouldOpenPopupOnSent";
export const SHOULD_SORT_BY_TYPE_KEY = "shouldSortByType";
export const DOWNLOAD_FOLDER_KEY = "downloadFolder";
export const TYPE_FOLDERS_KEY = "typeFolders";
export const FEATURE_TAB_STATE_KEY = "featureTabState";

export const BRIDGE_RESOURCE_CACHE_KEY = "bridgeResourceCacheByTab";
export const BRIDGE_HEADER_SNAPSHOTS_KEY = "bridgeHeaderSnapshots";
export const BRIDGE_REDIRECTS_KEY = "bridgeRedirects";
export const BRIDGE_THUMBNAILS_KEY = "bridgeThumbnails";
export const BRIDGE_LAST_ACTIVE_TAB_KEY = "bridgeLastActiveTabId";

export const FEATURE_KEYS: AdvancedFeatureKey[] = [
  "recorder", "webrtc", "recorder2", "mobileUserAgent", "search", "catch",
];
