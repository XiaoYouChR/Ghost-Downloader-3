import {
  Avatar,
  Button,
  Checkbox,
  makeStyles,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  SkeletonItem,
  Spinner,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  CheckmarkRegular,
  ChevronDownRegular,
  ChevronUpRegular,
  CopyRegular,
  DeleteRegular,
  MergeRegular,
  MoreHorizontalRegular,
  MultiselectLtrRegular,
  PlayFilled,
  PlayRegular,
  Speaker2Regular,
  SpeakerMuteRegular,
  VideoClipRegular,
} from "@fluentui/react-icons";
import type {MouseEvent} from "react";
import {memo, useEffect, useRef, useState} from "react";

import type {PopupResource, StreamVariant} from "../../shared/types";
import {
  canPreviewResource,
  canProbeResource,
  codecLabelOf,
  formatBytes,
  formatDuration,
  hasMuxedCodecs,
  isDashSegment,
  isManifestResource,
  kindOf,
  resolutionLabel,
  resourceVisualKindOf,
} from "../../shared/utils";
import {visualIcon} from "../fluent";
import {attachPreviewMedia, type PreviewMediaHandle} from "../resource-probe";
import {displayTitleOf} from "../resource-view";

export type CardSelection = "none" | "self" | "audio" | "both";

export interface ResourceCardProps {
  resource: PopupResource;
  thumbnailUrl?: string;
  pairedAudio?: PopupResource;
  subtitleHint?: string;
  connected: boolean;
  busy?: boolean;
  isProbing?: boolean;
  isAbsorbedAudio?: boolean;
  isExpanded?: boolean;
  selection?: CardSelection;
  onToggleExpand: (resourceId: string) => void;
  onSend: (resourceId: string, variantUrl?: string) => void;
  onMerge: (resourceIds: string[]) => void;
  onRemove: (resourceId: string) => void;
  onCopyUrl: (url: string) => void;
  onSelectedChange: (ids: string[], checked: boolean) => void;
}

type PreviewStatus = "loading" | "ready" | { error: string };

const MENU_ESTIMATED_WIDTH = 176;
const MENU_ESTIMATED_HEIGHT = 240;

const useStyles = makeStyles({
  card: {
    display: "flex",
    flexDirection: "column",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow2,
    overflow: "hidden",
    contentVisibility: "auto",
    transitionProperty: "border-color, box-shadow, background-color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      border: `1px solid ${tokens.colorNeutralStroke1Hover}`,
      boxShadow: tokens.shadow4,
    },
    "&:hover .gdCardHoverReveal": {
      opacity: 1,
    },
    "&:hover .gdCardMoreBtn": {
      opacity: 1,
    },
  },
  videoCard: {
    containIntrinsicSize: "auto 82px",
  },
  compactCard: {
    containIntrinsicSize: "auto 54px",
  },
  cardSelected: {
    border: `1px solid ${tokens.colorBrandStroke1}`,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "10px",
  },
  rowInteractive: {
    cursor: "pointer",
  },
  compactRow: {
    padding: "8px 10px",
  },
  rowSelected: {
    backgroundColor: tokens.colorBrandBackground2,
  },
  checkboxWrap: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
  },
  checkboxIndicator: {
    margin: 0,
  },
  thumbBox: {
    position: "relative",
    flexShrink: 0,
    width: "108px",
    height: "61px",
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    "@container (max-width: 380px)": {
      width: "92px",
      height: "52px",
    },
  },
  thumbBoxPortrait: {
    backgroundColor: "#000000",
  },
  thumbImg: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  thumbImgContain: {
    objectFit: "contain",
  },
  thumbScrim: {
    position: "absolute",
    inset: 0,
    backgroundImage: "linear-gradient(180deg, rgba(0,0,0,0.06) 0%, rgba(0,0,0,0.42) 100%)",
    pointerEvents: "none",
  },
  thumbPlaceholder: {
    width: "100%",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundImage: `linear-gradient(135deg, ${tokens.colorNeutralBackground3}, ${tokens.colorNeutralBackground4})`,
    color: tokens.colorNeutralForeground3,
    fontSize: "20px",
  },
  skeletonFill: {
    width: "100%",
    height: "100%",
  },
  qualityPill: {
    position: "absolute",
    top: "4px",
    left: "4px",
    padding: "1px 5px",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: "rgba(0, 0, 0, 0.72)",
    backdropFilter: "blur(6px)",
    color: "#ffffff",
    fontSize: "10px",
    lineHeight: "14px",
    fontWeight: 600,
    pointerEvents: "none",
  },
  livePill: {
    backgroundColor: "#d13438",
  },
  durationPill: {
    position: "absolute",
    right: "4px",
    bottom: "4px",
    padding: "1px 5px",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: "rgba(0, 0, 0, 0.78)",
    color: "#ffffff",
    fontSize: "10px",
    lineHeight: "14px",
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
    pointerEvents: "none",
  },
  playOverlay: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.28)",
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationFast,
    border: "none",
    cursor: "pointer",
    padding: 0,
    "&:focus-visible": {
      opacity: 1,
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  playOverlayVisible: {
    opacity: 1,
    backgroundColor: "rgba(0, 0, 0, 0.36)",
  },
  playCircle: {
    width: "30px",
    height: "30px",
    borderRadius: "999px",
    backgroundColor: "rgba(255, 255, 255, 0.92)",
    color: "#111111",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: tokens.shadow8,
  },
  body: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  title: {
    fontSize: "13px",
    lineHeight: "18px",
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    wordBreak: "break-word",
  },
  titleSingle: {
    WebkitLineClamp: 1,
  },
  metaRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
    fontSize: "11px",
    lineHeight: "15px",
    color: tokens.colorNeutralForeground3,
  },
  metaTag: {
    display: "inline-flex",
    alignItems: "center",
    padding: "0 5px",
    height: "17px",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
    fontSize: "10px",
    fontWeight: 500,
  },
  metaTagWarn: {
    backgroundColor: tokens.colorPaletteYellowBackground1,
    color: tokens.colorPaletteYellowForeground2,
  },
  qualityTrigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "0 6px",
    height: "18px",
    border: "none",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
    fontSize: "10px",
    fontWeight: 600,
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
    },
  },
  hintText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    maxWidth: "160px",
  },
  rightCol: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "2px",
  },
  moreBtn: {
    opacity: 0.48,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationFast,
  },
  sentIcon: {
    color: tokens.colorPaletteGreenForeground1,
  },
  subTrackList: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    display: "flex",
    flexDirection: "column",
  },
  subTrackRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 10px 6px 26px",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      backgroundColor: tokens.colorSubtleBackgroundHover,
    },
  },
  subTrackDivider: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  subTrackSelected: {
    backgroundColor: tokens.colorBrandBackground2,
    "&:hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
    },
  },
  subTrackIcon: {
    flexShrink: 0,
    color: tokens.colorNeutralForeground3,
    display: "flex",
    alignItems: "center",
  },
  subTrackLabel: {
    fontSize: "12px",
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
    whiteSpace: "nowrap",
  },
  subTrackMeta: {
    flex: 1,
    minWidth: 0,
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  inlineDrawer: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
    display: "flex",
    flexDirection: "column",
  },
  inlinePlayerBody: {
    padding: "8px 10px 6px",
  },
  videoStage: {
    position: "relative",
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    backgroundColor: "#000000",
    minHeight: "140px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  videoEl: {
    width: "100%",
    maxHeight: "220px",
    display: "block",
  },
  audioEl: {
    width: "100%",
    height: "40px",
    display: "block",
  },
  mediaOverlay: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "12px",
    backgroundColor: "rgba(0, 0, 0, 0.56)",
    color: "#ffffff",
    fontSize: "12px",
    textAlign: "center",
  },
  audioErrorText: {
    marginTop: "6px",
    fontSize: "11px",
    color: tokens.colorPaletteRedForeground1,
  },
  inlineActionBar: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    padding: "0 8px 6px",
  },
  inlineSpacer: {
    flex: 1,
  },
  inlineSectionHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 10px 4px",
    fontSize: "11px",
    fontWeight: 600,
    color: tokens.colorNeutralForeground3,
  },
  variantRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 10px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    transitionProperty: "background-color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      backgroundColor: tokens.colorSubtleBackgroundHover,
    },
  },
  variantMain: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "baseline",
    gap: "8px",
    overflow: "hidden",
  },
  variantPrimary: {
    fontSize: "12px",
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
    whiteSpace: "nowrap",
  },
  variantSecondary: {
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  contextOverlay: {
    position: "fixed",
    inset: 0,
    zIndex: 1000,
  },
  contextMenu: {
    position: "fixed",
    zIndex: 1001,
    minWidth: "160px",
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    padding: "4px",
  },
});

function formatBitrate(bandwidth?: number): string {
  if (!bandwidth || bandwidth <= 0) {
    return "";
  }
  if (bandwidth >= 1_000_000) {
    return `${(bandwidth / 1_000_000).toFixed(1)} Mbps`;
  }
  return `${Math.round(bandwidth / 1000)} kbps`;
}

function variantPartsOf(variant: StreamVariant): { primary: string; secondary: string } {
  const codec = codecLabelOf(variant.mime ?? "");
  const bitrate = formatBitrate(variant.bandwidth);
  if (variant.role === "audio") {
    return {
      primary: variant.label || chrome.i18n.getMessage("audioStream"),
      secondary: [chrome.i18n.getMessage("audioStream"), codec, bitrate].filter(Boolean).join("  "),
    };
  }
  const primary = resolutionLabel(variant.videoWidth, variant.videoHeight)
    || variant.label
    || chrome.i18n.getMessage("videoStream");
  return {
    primary,
    secondary: [codec, bitrate].filter(Boolean).join("  "),
  };
}

function variantCountOf(variants: StreamVariant[]): number {
  if (variants.length === 0) {
    return 0;
  }
  const videoCount = variants.filter((variant) => variant.role === "video").length;
  return videoCount > 0 ? videoCount : variants.length;
}

function parentCheckboxState(selection: CardSelection, isMergedDash: boolean): boolean | "mixed" {
  if (!isMergedDash) {
    return selection === "self" || selection === "both";
  }
  if (selection === "both") {
    return true;
  }
  if (selection === "self" || selection === "audio") {
    return "mixed";
  }
  return false;
}

function primaryTooltipOf({
  isMergedDash,
  isBlob,
  isSent,
  connected,
}: {
  isMergedDash: boolean;
  isBlob: boolean;
  isSent: boolean;
  connected: boolean;
}): string {
  if (isMergedDash) {
    if (!connected) {
      return chrome.i18n.getMessage("offlineCannotMerge");
    }
    if (isSent) {
      return chrome.i18n.getMessage("resendToDesktop");
    }
    return chrome.i18n.getMessage("downloadFullVideoTooltip");
  }
  if (!isBlob && !connected) {
    return chrome.i18n.getMessage("offlineCannotSend");
  }
  if (isBlob) {
    return chrome.i18n.getMessage("browserDownload");
  }
  if (isSent) {
    return chrome.i18n.getMessage("resendToDesktop");
  }
  return chrome.i18n.getMessage("download");
}

function InlineMediaPreview({
  resource,
  pairedAudio,
  isAudio,
  onCollapse,
}: {
  resource: PopupResource;
  pairedAudio?: PopupResource;
  isAudio: boolean;
  onCollapse: () => void;
}) {
  const styles = useStyles();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const handleRef = useRef<PreviewMediaHandle | null>(null);
  const [status, setStatus] = useState<PreviewStatus>("loading");
  const [isMuted, setIsMuted] = useState(!isAudio);

  useEffect(() => {
    const element = isAudio ? audioRef.current : videoRef.current;
    if (!element) {
      return;
    }
    setStatus("loading");
    setIsMuted(!isAudio);
    const handle = attachPreviewMedia(element, resource, {
      pairedAudio: isAudio ? undefined : pairedAudio,
      initialMuted: !isAudio,
      onReady: () => setStatus("ready"),
      onError: (reason) => setStatus({ error: reason }),
      onMutedChange: setIsMuted,
    });
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
    // Depend on stable media URLs/IDs so metadata updates do not interrupt active playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource.id, resource.url, pairedAudio?.id, pairedAudio?.url, isAudio]);

  function toggleMuted() {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    handleRef.current?.setMuted(nextMuted);
  }

  const muteLabel = chrome.i18n.getMessage(isMuted ? "unmutePreview" : "mutePreview");

  return (
    <div className={styles.inlineDrawer} onClick={(event) => event.stopPropagation()}>
      <div className={styles.inlinePlayerBody}>
        {isAudio ? (
          <>
            <audio
              ref={audioRef}
              autoPlay
              className={styles.audioEl}
              controls
              preload="auto"
            />
            {typeof status === "object" && (
              <div className={styles.audioErrorText}>{status.error}</div>
            )}
          </>
        ) : (
          <div className={styles.videoStage}>
            <video
              ref={videoRef}
              autoPlay
              className={styles.videoEl}
              controls
              muted
              playsInline
              preload="auto"
            />
            {status === "loading" && (
              <div className={styles.mediaOverlay}>
                <Spinner size="tiny" />
              </div>
            )}
            {typeof status === "object" && (
              <div className={styles.mediaOverlay}>{status.error}</div>
            )}
          </div>
        )}
      </div>
      <div className={styles.inlineActionBar}>
        {!isAudio && (
          <Tooltip content={muteLabel} relationship="label">
            <Button
              appearance="subtle"
              aria-label={muteLabel}
              icon={isMuted ? <SpeakerMuteRegular /> : <Speaker2Regular />}
              size="small"
              onClick={toggleMuted}
            />
          </Tooltip>
        )}
        <div className={styles.inlineSpacer} />
        <Button appearance="subtle" size="small" onClick={onCollapse}>
          {chrome.i18n.getMessage("collapse")}
        </Button>
      </div>
    </div>
  );
}

export const ResourceCard = memo(function ResourceCard({
  resource,
  thumbnailUrl,
  pairedAudio,
  subtitleHint,
  connected,
  busy,
  isProbing,
  isAbsorbedAudio,
  isExpanded,
  selection,
  onToggleExpand,
  onSend,
  onMerge,
  onRemove,
  onCopyUrl,
  onSelectedChange,
}: ResourceCardProps) {
  const styles = useStyles();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [isActionHot, setIsActionHot] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (isExpanded) {
      cardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [isExpanded]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setContextMenu(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [contextMenu]);

  const kind = kindOf(resource);
  const isVideo = kind === "video";
  const isAudio = kind === "audio";
  const isManifest = isManifestResource(resource);
  const isMergedDash = Boolean(pairedAudio);
  const isBlob = resource.url.startsWith("blob:");
  const isSent = Boolean(resource.sentToDesktopAt);
  const isMultiSelect = selection !== undefined;
  const canPreview = canPreviewResource(resource);
  const variants = resource.variants ?? [];
  const variantCount = variantCountOf(variants);
  const canExpand = canPreview || variantCount > 0;
  const isUnpairedVideoOnly = isVideo
    && !pairedAudio
    && !isManifest
    && resource.trackComposition !== "muxed"
    && !hasMuxedCodecs(resource.mime)
    && (resource.trackComposition === "video_only" || isDashSegment(resource));

  const title = displayTitleOf(resource);
  const ResourceIcon = visualIcon(resourceVisualKindOf(resource));
  const isPortrait = Boolean(
    resource.videoWidth && resource.videoHeight && resource.videoHeight > resource.videoWidth,
  );
  const resText = isVideo ? resolutionLabel(resource.videoWidth, resource.videoHeight) : "";
  const topLeftBadge = resource.isLive ? chrome.i18n.getMessage("liveStream") : resText;
  const durationText = !resource.isLive && resource.duration && resource.duration > 0
    ? formatDuration(resource.duration)
    : "";
  const totalSize = isManifest ? 0 : resource.size + (pairedAudio?.size ?? 0);
  const codec = isManifest ? "" : codecLabelOf(resource.mime);

  const canSend = !busy && (isBlob || connected);
  const canPrimaryAction = isMergedDash ? (!busy && connected) : canSend;
  const primaryTooltip = primaryTooltipOf({ isMergedDash, isBlob, isSent, connected });

  let primaryIcon = isMergedDash ? <MergeRegular /> : <ArrowDownloadRegular />;
  if (isSent) {
    primaryIcon = canPrimaryAction && isActionHot
      ? <ArrowClockwiseRegular />
      : <CheckmarkRegular className={styles.sentIcon} />;
  }

  const groupIds = pairedAudio ? [resource.id, pairedAudio.id] : [resource.id];
  const isSelfSelected = selection === "self" || selection === "both";
  const isAudioSelected = selection === "audio" || selection === "both";
  const parentChecked = selection ? parentCheckboxState(selection, isMergedDash) : false;

  function triggerPrimaryAction() {
    if (!canPrimaryAction) {
      return;
    }
    if (pairedAudio) {
      onMerge([resource.id, pairedAudio.id]);
    } else {
      onSend(resource.id);
    }
  }

  function onCardClick() {
    if (isMultiSelect) {
      onSelectedChange(groupIds, parentChecked !== true);
      return;
    }
    if (canExpand) {
      onToggleExpand(resource.id);
    }
  }

  function openContextMenu(event: MouseEvent) {
    event.preventDefault();
    const x = Math.min(event.clientX, Math.max(8, window.innerWidth - MENU_ESTIMATED_WIDTH));
    const y = Math.min(event.clientY, Math.max(8, window.innerHeight - MENU_ESTIMATED_HEIGHT));
    setContextMenu({ x, y });
  }

  function renderThumbMedia() {
    if (isProbing && !thumbnailUrl) {
      return <SkeletonItem className={styles.skeletonFill} shape="rectangle" />;
    }
    if (thumbnailUrl) {
      return (
        <>
          <img
            alt=""
            className={mergeClasses(styles.thumbImg, isPortrait && styles.thumbImgContain)}
            src={thumbnailUrl}
          />
          <div className={styles.thumbScrim} />
        </>
      );
    }
    return (
      <div className={styles.thumbPlaceholder}>
        <ResourceIcon />
      </div>
    );
  }

  function renderMenuItems(close?: () => void) {
    const run = (fn: () => void) => () => {
      close?.();
      fn();
    };
    return (
      <>
        {canPreview && (
          <MenuItem icon={<PlayRegular />} onClick={run(() => onToggleExpand(resource.id))}>
            {chrome.i18n.getMessage("preview")}
          </MenuItem>
        )}
        {!canPreview && variantCount > 0 && (
          <MenuItem icon={<ChevronDownRegular />} onClick={run(() => onToggleExpand(resource.id))}>
            {chrome.i18n.getMessage("chooseQuality")}
          </MenuItem>
        )}
        <MenuItem icon={<CopyRegular />} onClick={run(() => onCopyUrl(resource.url))}>
          {chrome.i18n.getMessage("copyLink")}
        </MenuItem>
        {pairedAudio && (
          <>
            <MenuItem
              disabled={!canSend}
              icon={<VideoClipRegular />}
              onClick={run(() => onSend(resource.id))}
            >
              {chrome.i18n.getMessage("downloadVideoTrackOnly")}
            </MenuItem>
            <MenuItem
              disabled={!canSend}
              icon={<Speaker2Regular />}
              onClick={run(() => onSend(pairedAudio.id))}
            >
              {chrome.i18n.getMessage("downloadAudioTrackOnly")}
            </MenuItem>
          </>
        )}
        <MenuDivider />
        <MenuItem
          icon={<MultiselectLtrRegular />}
          onClick={run(() => onSelectedChange(groupIds, true))}
        >
          {chrome.i18n.getMessage("multiSelect")}
        </MenuItem>
        <MenuItem icon={<DeleteRegular />} onClick={run(() => onRemove(resource.id))}>
          {chrome.i18n.getMessage("remove")}
        </MenuItem>
      </>
    );
  }

  let videoTrackMeta = "";
  let audioTrackMeta = "";
  if (isMultiSelect && pairedAudio) {
    videoTrackMeta = [resText, codec, resource.size > 0 ? formatBytes(resource.size) : ""]
      .filter(Boolean)
      .join("  ");
    audioTrackMeta = [codecLabelOf(pairedAudio.mime), pairedAudio.size > 0 ? formatBytes(pairedAudio.size) : ""]
      .filter(Boolean)
      .join("  ");
  }

  return (
    <>
      <div
        ref={cardRef}
        className={mergeClasses(
          styles.card,
          isVideo ? styles.videoCard : styles.compactCard,
          isMultiSelect && selection !== "none" && styles.cardSelected,
        )}
        data-probe-id={canProbeResource(resource) ? resource.id : undefined}
        onContextMenu={openContextMenu}
      >
        <div
          className={mergeClasses(
            styles.row,
            (isMultiSelect || canExpand) && styles.rowInteractive,
            !isVideo && styles.compactRow,
            isMultiSelect && !isMergedDash && isSelfSelected && styles.rowSelected,
          )}
          onClick={onCardClick}
        >
          {isMultiSelect && (
            <div className={styles.checkboxWrap} onClick={(event) => event.stopPropagation()}>
              <Checkbox
                aria-label={chrome.i18n.getMessage("selectResourceLabel", [title])}
                checked={parentChecked}
                indicator={{ className: styles.checkboxIndicator }}
                onChange={(_event, data) => onSelectedChange(groupIds, data.checked === true)}
              />
            </div>
          )}

          {isVideo ? (
            <div className={mergeClasses(styles.thumbBox, isPortrait && thumbnailUrl && styles.thumbBoxPortrait)}>
              {renderThumbMedia()}
              {topLeftBadge && (
                <span className={mergeClasses(styles.qualityPill, resource.isLive && styles.livePill)}>
                  {topLeftBadge}
                </span>
              )}
              {durationText && <span className={styles.durationPill}>{durationText}</span>}
              {!isMultiSelect && canPreview && (
                <button
                  aria-label={chrome.i18n.getMessage("preview")}
                  className={mergeClasses(
                    styles.playOverlay,
                    "gdCardHoverReveal",
                    isExpanded && styles.playOverlayVisible,
                  )}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleExpand(resource.id);
                  }}
                >
                  <span className={styles.playCircle}>
                    <PlayFilled fontSize={14} />
                  </span>
                </button>
              )}
            </div>
          ) : (
            <Avatar
              color="colorful"
              icon={<ResourceIcon />}
              idForColor={resource.id}
              shape="square"
              size={32}
            />
          )}

          <div className={styles.body}>
            <Tooltip content={title} relationship="description" showDelay={400}>
              <div className={mergeClasses(styles.title, !isVideo && styles.titleSingle)}>{title}</div>
            </Tooltip>
            <div className={styles.metaRow}>
              {totalSize > 0 && <span>{formatBytes(totalSize)}</span>}
              {!isVideo && durationText && <span>{durationText}</span>}
              {variantCount > 0 && (
                <button
                  className={styles.qualityTrigger}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleExpand(resource.id);
                  }}
                >
                  <span>{chrome.i18n.getMessage("qualityCount", [String(variantCount)])}</span>
                  {isExpanded
                    ? <ChevronUpRegular fontSize={10} />
                    : <ChevronDownRegular fontSize={10} />}
                </button>
              )}
              {isUnpairedVideoOnly && (
                <span className={mergeClasses(styles.metaTag, styles.metaTagWarn)}>
                  {chrome.i18n.getMessage("videoOnlyTag")}
                </span>
              )}
              {isAbsorbedAudio && (
                <span className={styles.metaTag}>
                  {chrome.i18n.getMessage("pairedTag")}
                </span>
              )}
              {codec && <span>{codec}</span>}
              {subtitleHint && <span className={styles.hintText}>{subtitleHint}</span>}
            </div>
          </div>

          <div className={styles.rightCol} onClick={(event) => event.stopPropagation()}>
            <Tooltip content={primaryTooltip} relationship="label">
              <Button
                appearance={isSent ? "subtle" : "primary"}
                aria-label={primaryTooltip}
                disabledFocusable={!canPrimaryAction}
                icon={primaryIcon}
                size="small"
                onBlur={() => setIsActionHot(false)}
                onClick={triggerPrimaryAction}
                onFocus={() => setIsActionHot(true)}
                onMouseEnter={() => setIsActionHot(true)}
                onMouseLeave={() => setIsActionHot(false)}
              />
            </Tooltip>
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Tooltip content={chrome.i18n.getMessage("moreOptions")} relationship="label">
                  <Button
                    appearance="subtle"
                    aria-label={chrome.i18n.getMessage("moreOptions")}
                    className={mergeClasses(styles.moreBtn, "gdCardMoreBtn")}
                    icon={<MoreHorizontalRegular />}
                    size="small"
                  />
                </Tooltip>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>{renderMenuItems()}</MenuList>
              </MenuPopover>
            </Menu>
          </div>
        </div>

        {isMultiSelect && pairedAudio && (
          <div className={styles.subTrackList} onClick={(event) => event.stopPropagation()}>
            <div
              className={mergeClasses(styles.subTrackRow, isSelfSelected && styles.subTrackSelected)}
              onClick={() => onSelectedChange([resource.id], !isSelfSelected)}
            >
              <Checkbox
                aria-label={chrome.i18n.getMessage("videoTrack")}
                checked={isSelfSelected}
                indicator={{ className: styles.checkboxIndicator }}
                onClick={(event) => event.stopPropagation()}
                onChange={(_event, data) => onSelectedChange([resource.id], data.checked === true)}
              />
              <span className={styles.subTrackIcon}>
                <VideoClipRegular fontSize={14} />
              </span>
              <span className={styles.subTrackLabel}>{chrome.i18n.getMessage("videoTrack")}</span>
              {videoTrackMeta && <span className={styles.subTrackMeta}>{videoTrackMeta}</span>}
            </div>
            <div
              className={mergeClasses(
                styles.subTrackRow,
                styles.subTrackDivider,
                isAudioSelected && styles.subTrackSelected,
              )}
              onClick={() => onSelectedChange([pairedAudio.id], !isAudioSelected)}
            >
              <Checkbox
                aria-label={chrome.i18n.getMessage("audioTrack")}
                checked={isAudioSelected}
                indicator={{ className: styles.checkboxIndicator }}
                onClick={(event) => event.stopPropagation()}
                onChange={(_event, data) => onSelectedChange([pairedAudio.id], data.checked === true)}
              />
              <span className={styles.subTrackIcon}>
                <Speaker2Regular fontSize={14} />
              </span>
              <span className={styles.subTrackLabel}>{chrome.i18n.getMessage("audioTrack")}</span>
              {audioTrackMeta && <span className={styles.subTrackMeta}>{audioTrackMeta}</span>}
            </div>
          </div>
        )}

        {isExpanded && canPreview && (
          <InlineMediaPreview
            isAudio={isAudio}
            pairedAudio={pairedAudio}
            resource={resource}
            onCollapse={() => onToggleExpand(resource.id)}
          />
        )}

        {isExpanded && !canPreview && variantCount > 0 && (
          <div className={styles.inlineDrawer} onClick={(event) => event.stopPropagation()}>
            <div className={styles.inlineSectionHead}>
              <span>{chrome.i18n.getMessage("qualitiesTitle")}</span>
              <Button appearance="subtle" size="small" onClick={() => onToggleExpand(resource.id)}>
                {chrome.i18n.getMessage("collapse")}
              </Button>
            </div>
            {variants.map((variant) => {
              const parts = variantPartsOf(variant);
              const downloadVariantLabel = connected
                ? chrome.i18n.getMessage("downloadQuality")
                : chrome.i18n.getMessage("offlineCannotSend");
              return (
                <div key={variant.url} className={styles.variantRow}>
                  <div className={styles.variantMain}>
                    <span className={styles.variantPrimary}>{parts.primary}</span>
                    {parts.secondary && <span className={styles.variantSecondary}>{parts.secondary}</span>}
                  </div>
                  <Tooltip content={chrome.i18n.getMessage("copyLink")} relationship="label">
                    <Button
                      appearance="subtle"
                      aria-label={chrome.i18n.getMessage("copyLink")}
                      icon={<CopyRegular />}
                      size="small"
                      onClick={() => onCopyUrl(variant.url)}
                    />
                  </Tooltip>
                  <Tooltip content={downloadVariantLabel} relationship="label">
                    <Button
                      appearance="subtle"
                      aria-label={downloadVariantLabel}
                      disabledFocusable={!canSend}
                      icon={<ArrowDownloadRegular />}
                      size="small"
                      onClick={() => {
                        if (canSend) {
                          onSend(resource.id, variant.url);
                        }
                      }}
                    />
                  </Tooltip>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {contextMenu && (
        <>
          <div
            className={styles.contextOverlay}
            onClick={() => setContextMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault();
              setContextMenu(null);
            }}
          />
          <MenuList
            className={styles.contextMenu}
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {renderMenuItems(() => setContextMenu(null))}
          </MenuList>
        </>
      )}
    </>
  );
});
