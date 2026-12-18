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
import {memo, useEffect, useRef, useState, type JSX} from "react";

import type {Resource} from "../../models/resource";
import {parseMediaMime} from "../../shared/media-head";
import type {SendMode, StreamVariant} from "../../shared/types";
import {resourceColor, resourceIcon} from "../fluent";
import {toReadableBitrate, toReadableDuration, toReadableSize, toResolutionLabel} from "../format";
import {mountMediaPreview, type MediaPreviewHandle} from "../resource-probe";

export type CardSelection = "none" | "self" | "audio" | "both";

export interface ResourceCardProps {
  resource: Resource;
  thumbnailUrl?: string;
  subtitleHint?: string;
  isConnected: boolean;
  isBusy?: boolean;
  isProbing?: boolean;
  isAbsorbedAudio?: boolean;
  isExpanded?: boolean;
  selection?: CardSelection;
  onToggleExpand: (resourceId: string) => void;
  onSend: (ids: string[], options?: { mode?: SendMode; variantUrl?: string }) => void;
  onRemove: (resourceId: string) => void;
  onCopyUrl: (url: string) => void;
  onSelectedChange: (ids: string[], checked: boolean) => void;
}

type PreviewStatus = "loading" | "ready" | { error: string };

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
});

function toVariantParts(variant: StreamVariant): { primary: string; secondary: string } {
  const codec = parseMediaMime(variant.mime).codec;
  const bitrate = toReadableBitrate(variant.bandwidth);
  if (variant.role === "audio") {
    return {
      primary: variant.label || chrome.i18n.getMessage("audioStream"),
      secondary: [chrome.i18n.getMessage("audioStream"), codec, bitrate].filter(Boolean).join("  "),
    };
  }
  return {
    primary: toResolutionLabel(variant.videoWidth, variant.videoHeight)
      || variant.label
      || chrome.i18n.getMessage("videoStream"),
    secondary: [codec, bitrate].filter(Boolean).join("  "),
  };
}

function toVariantCount(variants: readonly StreamVariant[]): number {
  if (variants.length === 0) {
    return 0;
  }
  const videoCount = variants.filter((variant) => variant.role === "video").length;
  return videoCount > 0 ? videoCount : variants.length;
}

function toParentChecked(selection: CardSelection, hasPairedAudio: boolean): boolean | "mixed" {
  if (!hasPairedAudio) {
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

function toPrimaryTooltip(resource: Resource, isConnected: boolean): string {
  if (resource.pairedAudio) {
    if (!isConnected) {
      return chrome.i18n.getMessage("offlineCannotMerge");
    }
    return chrome.i18n.getMessage(resource.isSent ? "resendToDesktop" : "downloadFullVideoTooltip");
  }
  if (resource.url.startsWith("blob:")) {
    return chrome.i18n.getMessage("browserDownload");
  }
  if (!isConnected) {
    return chrome.i18n.getMessage("offlineCannotSend");
  }
  return chrome.i18n.getMessage(resource.isSent ? "resendToDesktop" : "download");
}

function InlineMediaPreview({
  resource,
  isAudio,
  onCollapse,
}: {
  resource: Resource;
  isAudio: boolean;
  onCollapse: () => void;
}): JSX.Element {
  const styles = useStyles();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const handleRef = useRef<MediaPreviewHandle | null>(null);
  const [status, setStatus] = useState<PreviewStatus>("loading");
  const [isMuted, setIsMuted] = useState(!isAudio);

  useEffect(() => {
    const element = isAudio ? audioRef.current : videoRef.current;
    if (!element) {
      return;
    }
    setStatus("loading");
    setIsMuted(!isAudio);
    const handle = mountMediaPreview(element, resource, {
      initialMuted: !isAudio,
      onReady: () => setStatus("ready"),
      onError: (reason) => setStatus({ error: reason }),
      onMutedChange: setIsMuted,
    });
    handleRef.current = handle;
    return () => {
      handle.unmount();
      handleRef.current = null;
    };
    // Depend on stable media URLs/IDs so metadata updates do not interrupt active playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource.id, resource.url, resource.pairedAudio?.id, resource.pairedAudio?.url, isAudio]);

  function toggleMuted(): void {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    handleRef.current?.setMuted(nextMuted);
  }

  const muteLabel = chrome.i18n.getMessage(isMuted ? "unmutePreview" : "mutePreview");

  return (
    <div
      className={styles.inlineDrawer}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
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
  subtitleHint,
  isConnected,
  isBusy,
  isProbing,
  isAbsorbedAudio,
  isExpanded,
  selection,
  onToggleExpand,
  onSend,
  onRemove,
  onCopyUrl,
  onSelectedChange,
}: ResourceCardProps): JSX.Element {
  const styles = useStyles();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [isActionHot, setIsActionHot] = useState(false);

  useEffect(() => {
    if (isExpanded) {
      cardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [isExpanded]);

  const pairedAudio = resource.pairedAudio;
  const isVideo = resource.kind === "video";
  const isMultiSelect = selection !== undefined;
  const variantCount = toVariantCount(resource.variants);
  const canExpand = resource.canPreview || variantCount > 0;
  const isUnpairedVideoOnly = isVideo
    && !pairedAudio
    && !resource.isManifest
    && !resource.isMuxed
    && (resource.hasVideo || resource.isDashTrack);

  const title = resource.displayTitle;
  const ResourceIcon = resourceIcon(resource.kind, resource.isManifest);
  const isPortrait = resource.width > 0 && resource.height > resource.width;
  const resText = isVideo ? toResolutionLabel(resource.width, resource.height) : "";
  const topLeftBadge = resource.isLive ? chrome.i18n.getMessage("liveStream") : resText;
  const durationText = resource.effectiveDuration > 0 ? toReadableDuration(resource.effectiveDuration) : "";
  const totalSize = resource.isManifest ? 0 : resource.size + (pairedAudio?.size ?? 0);
  const codec = resource.isManifest ? "" : resource.codec;

  const canSend = !isBusy && (resource.url.startsWith("blob:") || isConnected);
  const canPrimaryAction = pairedAudio ? (!isBusy && isConnected) : canSend;
  const primaryTooltip = toPrimaryTooltip(resource, isConnected);

  let primaryIcon = pairedAudio ? <MergeRegular /> : <ArrowDownloadRegular />;
  if (resource.isSent) {
    primaryIcon = canPrimaryAction && isActionHot
      ? <ArrowClockwiseRegular />
      : <CheckmarkRegular className={styles.sentIcon} />;
  }

  const groupIds = pairedAudio ? [resource.id, pairedAudio.id] : [resource.id];
  const isSelfSelected = selection === "self" || selection === "both";
  const isAudioSelected = selection === "audio" || selection === "both";
  const parentChecked = selection ? toParentChecked(selection, Boolean(pairedAudio)) : false;

  function triggerPrimaryAction(): void {
    if (!canPrimaryAction) {
      return;
    }
    if (pairedAudio) {
      onSend([resource.id, pairedAudio.id], { mode: "merge" });
    } else {
      onSend([resource.id], { mode: "single" });
    }
  }

  function onCardClick(): void {
    if (isMultiSelect) {
      onSelectedChange(groupIds, parentChecked !== true);
    } else if (canExpand) {
      onToggleExpand(resource.id);
    }
  }

  function renderThumbMedia(): JSX.Element {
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

  function renderMenuItems(): JSX.Element {
    return (
      <>
        {resource.canPreview && (
          <MenuItem icon={<PlayRegular />} onClick={() => onToggleExpand(resource.id)}>
            {chrome.i18n.getMessage("preview")}
          </MenuItem>
        )}
        {!resource.canPreview && variantCount > 0 && (
          <MenuItem icon={<ChevronDownRegular />} onClick={() => onToggleExpand(resource.id)}>
            {chrome.i18n.getMessage("chooseQuality")}
          </MenuItem>
        )}
        <MenuItem icon={<CopyRegular />} onClick={() => onCopyUrl(resource.url)}>
          {chrome.i18n.getMessage("copyLink")}
        </MenuItem>
        {pairedAudio && (
          <>
            <MenuItem
              disabled={!canSend}
              icon={<VideoClipRegular />}
              onClick={() => onSend([resource.id], { mode: "single" })}
            >
              {chrome.i18n.getMessage("downloadVideoTrackOnly")}
            </MenuItem>
            <MenuItem
              disabled={!canSend}
              icon={<Speaker2Regular />}
              onClick={() => onSend([pairedAudio.id], { mode: "single" })}
            >
              {chrome.i18n.getMessage("downloadAudioTrackOnly")}
            </MenuItem>
          </>
        )}
        <MenuDivider />
        <MenuItem
          icon={<MultiselectLtrRegular />}
          onClick={() => onSelectedChange(groupIds, true)}
        >
          {chrome.i18n.getMessage("multiSelect")}
        </MenuItem>
        <MenuItem icon={<DeleteRegular />} onClick={() => onRemove(resource.id)}>
          {chrome.i18n.getMessage("remove")}
        </MenuItem>
      </>
    );
  }

  const downloadVariantLabel = chrome.i18n.getMessage(isConnected ? "downloadQuality" : "offlineCannotSend");

  return (
    <Menu openOnContext>
      <MenuTrigger disableButtonEnhancement>
        <div
          ref={cardRef}
          className={mergeClasses(
            styles.card,
            isVideo ? styles.videoCard : styles.compactCard,
            isMultiSelect && selection !== "none" && styles.cardSelected,
          )}
          data-probe-id={resource.canProbe ? resource.id : undefined}
        >
          <div
            className={mergeClasses(
              styles.row,
              (isMultiSelect || canExpand) && styles.rowInteractive,
              !isVideo && styles.compactRow,
              isMultiSelect && !pairedAudio && isSelfSelected && styles.rowSelected,
            )}
            onClick={onCardClick}
          >
            {isMultiSelect && (
              <div className={styles.checkboxWrap} onClick={(event) => event.stopPropagation()}>
                <Checkbox
                  aria-label={chrome.i18n.getMessage("selectResourceLabel", [title])}
                  checked={parentChecked}
                  indicator={{ className: styles.checkboxIndicator }}
                  onChange={(_, data) => onSelectedChange(groupIds, data.checked === true)}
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
                {!isMultiSelect && resource.canPreview && (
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
                color={resourceColor(resource.kind, resource.isManifest)}
                icon={<ResourceIcon />}
                shape="square"
                size={32}
              />
            )}

            <div className={styles.body}>
              <Tooltip content={title} relationship="description" showDelay={400}>
                <div className={mergeClasses(styles.title, !isVideo && styles.titleSingle)}>{title}</div>
              </Tooltip>
              <div className={styles.metaRow}>
                {totalSize > 0 && <span>{toReadableSize(totalSize)}</span>}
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
                    {isExpanded ? <ChevronUpRegular fontSize={10} /> : <ChevronDownRegular fontSize={10} />}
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

            <div
              className={styles.rightCol}
              onClick={(event) => event.stopPropagation()}
            >
              <Tooltip content={primaryTooltip} relationship="label">
                <Button
                  appearance={resource.isSent ? "subtle" : "primary"}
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
            <div
              className={styles.subTrackList}
              onClick={(event) => event.stopPropagation()}
            >
              {[
                {
                  id: resource.id,
                  isSelected: isSelfSelected,
                  label: chrome.i18n.getMessage("videoTrack"),
                  icon: <VideoClipRegular fontSize={14} />,
                  meta: [resText, codec, resource.size > 0 ? toReadableSize(resource.size) : ""].filter(Boolean).join("  "),
                },
                {
                  id: pairedAudio.id,
                  isSelected: isAudioSelected,
                  label: chrome.i18n.getMessage("audioTrack"),
                  icon: <Speaker2Regular fontSize={14} />,
                  meta: [pairedAudio.codec, pairedAudio.size > 0 ? toReadableSize(pairedAudio.size) : ""].filter(Boolean).join("  "),
                },
              ].map((track, index) => (
                <div
                  key={track.id}
                  className={mergeClasses(
                    styles.subTrackRow,
                    index > 0 && styles.subTrackDivider,
                    track.isSelected && styles.subTrackSelected,
                  )}
                  onClick={() => onSelectedChange([track.id], !track.isSelected)}
                >
                  <Checkbox
                    aria-label={track.label}
                    checked={track.isSelected}
                    indicator={{ className: styles.checkboxIndicator }}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(_, data) => onSelectedChange([track.id], data.checked === true)}
                  />
                  <span className={styles.subTrackIcon}>{track.icon}</span>
                  <span className={styles.subTrackLabel}>{track.label}</span>
                  {track.meta && <span className={styles.subTrackMeta}>{track.meta}</span>}
                </div>
              ))}
            </div>
          )}

          {isExpanded && resource.canPreview && (
            <InlineMediaPreview
              isAudio={resource.kind === "audio"}
              resource={resource}
              onCollapse={() => onToggleExpand(resource.id)}
            />
          )}

          {isExpanded && !resource.canPreview && variantCount > 0 && (
            <div
              className={styles.inlineDrawer}
              onClick={(event) => event.stopPropagation()}
            >
              <div className={styles.inlineSectionHead}>
                <span>{chrome.i18n.getMessage("qualitiesTitle")}</span>
                <Button appearance="subtle" size="small" onClick={() => onToggleExpand(resource.id)}>
                  {chrome.i18n.getMessage("collapse")}
                </Button>
              </div>
              {resource.variants.map((variant) => {
                const parts = toVariantParts(variant);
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
                            onSend([resource.id], { mode: "single", variantUrl: variant.url });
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
      </MenuTrigger>
      <MenuPopover>
        <MenuList>{renderMenuItems()}</MenuList>
      </MenuPopover>
    </Menu>
  );
});
