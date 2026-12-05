import {CAT_CATCH_SCRIPT_FEATURES} from "./cat-catch";
import type {AdvancedFeatureKey} from "./types";

export const CANDIDATE_PORTS = [14370, 24370, 34370, 44370, 38370];
export const DEFAULT_SERVER_URL = "ws://127.0.0.1:14370";
export const BYPASS_SHORTCUT_KEY = "bypassShortcut";

function msg(key: string): string {
  return globalThis.chrome?.i18n?.getMessage?.(key) ?? key;
}

export const EXTENSION_VERSION = globalThis.chrome?.runtime?.getManifest?.().version ?? "";

export const ADVANCED_FEATURES: Array<{
  key: AdvancedFeatureKey;
  title: string;
  description: string;
  reloadRequired?: boolean;
}> = [
  {
    key: "recorder",
    title: msg("videoRecording"),
    description: msg("videoRecordingDescription"),
  },
  {
    key: "webrtc",
    title: msg("recordWebRTC"),
    description: msg("recordWebRTCDescription"),
    reloadRequired: CAT_CATCH_SCRIPT_FEATURES.webrtc.reloadRequired,
  },
  {
    key: "recorder2",
    title: msg("screenCapture"),
    description: msg("screenCaptureDescription"),
  },
  {
    key: "mobileUserAgent",
    title: msg("mobileUserAgent"),
    description: msg("mobileUserAgentDescription"),
    reloadRequired: true,
  },
  {
    key: "search",
    title: msg("deepSearch"),
    description: msg("deepSearchDescription"),
    reloadRequired: CAT_CATCH_SCRIPT_FEATURES.search.reloadRequired,
  },
  {
    key: "catch",
    title: msg("cacheCapture"),
    description: msg("cacheCaptureDescription"),
    reloadRequired: CAT_CATCH_SCRIPT_FEATURES.catch.reloadRequired,
  },
];

export const PLAYBACK_RATE_OPTIONS = [0.5, 1, 1.5, 2];
