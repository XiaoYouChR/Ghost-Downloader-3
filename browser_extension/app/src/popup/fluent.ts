import type {ComponentType} from "react";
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

export function featureIcon(key: AdvancedFeatureKey): ComponentType {
  return ICON_BY_FEATURE[key];
}
