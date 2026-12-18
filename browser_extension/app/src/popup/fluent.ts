import type {ComponentType} from "react";
import type {AvatarNamedColor} from "@fluentui/react-components";
import {
  DataUsageRegular,
  DocumentArrowDownRegular,
  DocumentPdfRegular,
  DocumentTableRegular,
  DocumentTextRegular,
  FolderZipRegular,
  GlobeVideoRegular,
  ImageRegular,
  MusicNote2Regular,
  PhoneRegular,
  SearchRegular,
  StorageRegular,
  TabDesktopRegular,
  VideoClipRegular,
} from "@fluentui/react-icons";

import type {AdvancedFeatureKey, ResourceKind} from "../shared/types";

const ICON_BY_KIND: Record<ResourceKind, ComponentType> = {
  video: VideoClipRegular,
  audio: MusicNote2Regular,
  archive: FolderZipRegular,
  document: DocumentTextRegular,
  pdf: DocumentPdfRegular,
  spreadsheet: DocumentTableRegular,
  image: ImageRegular,
  other: DocumentArrowDownRegular,
};

// The colours file managers use, so a type reads at a glance: red PDFs, green spreadsheets.
const COLOR_BY_KIND: Record<ResourceKind, AvatarNamedColor> = {
  video: "purple",
  audio: "pumpkin",
  archive: "marigold",
  document: "royal-blue",
  pdf: "red",
  spreadsheet: "dark-green",
  image: "teal",
  other: "steel",
};

const ICON_BY_FEATURE: Record<AdvancedFeatureKey, ComponentType> = {
  recorder: VideoClipRegular,
  webrtc: DataUsageRegular,
  recorder2: TabDesktopRegular,
  mobileUserAgent: PhoneRegular,
  search: SearchRegular,
  catch: StorageRegular,
};

export function resourceIcon(kind: ResourceKind, isManifest = false): ComponentType {
  return isManifest ? GlobeVideoRegular : ICON_BY_KIND[kind];
}

export function resourceColor(kind: ResourceKind, isManifest = false): AvatarNamedColor {
  return isManifest ? "magenta" : COLOR_BY_KIND[kind];
}

export function featureIcon(key: AdvancedFeatureKey): ComponentType {
  return ICON_BY_FEATURE[key];
}
