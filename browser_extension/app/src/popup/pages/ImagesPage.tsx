import {
  Button,
  Caption1,
  makeStyles,
  Menu,
  MenuButton,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  Slider,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowSortDownRegular,
  ArrowSortUpRegular,
  ArrowSyncRegular,
  CheckboxCheckedRegular,
  CheckboxIndeterminateRegular,
  DismissRegular,
  FilterRegular,
  ImageRegular,
} from "@fluentui/react-icons";
import {useCallback, useEffect, useMemo, useState} from "react";

import type {ScannedImage, SortDirection} from "../../shared/types";
import {fileExtension, filenameFromUrl} from "../../shared/utils";
import {EmptyState} from "../components/EmptyState";
import {ImageCard} from "../components/ImageCard";
import {scanActiveTabImages} from "../scan-images";

type SortField = "area" | "width" | "height";
type ImageSort = { field: SortField; direction: SortDirection };
type EnrichedImage = ScannedImage & { ext: string; area: number };
type FormatCount = { format: string; count: number };

const SORT_FIELD_LABELS: Record<SortField, string> = {
  area: chrome.i18n.getMessage("sortByArea"),
  width: chrome.i18n.getMessage("sortByWidth"),
  height: chrome.i18n.getMessage("sortByHeight"),
};

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground2,
    containerType: "inline-size",
  },
  header: {
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    height: "40px",
    padding: "0 10px 0 8px",
  },
  countText: {
    marginLeft: "4px",
    fontSize: "12px",
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: "tabular-nums",
  },
  spacer: {
    flex: 1,
  },
  filterPanel: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "8px 12px 10px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  sliderRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  sliderLabel: {
    flexShrink: 0,
    width: "24px",
    color: tokens.colorNeutralForeground2,
  },
  slider: {
    flex: 1,
    minWidth: 0,
  },
  sliderValue: {
    flexShrink: 0,
    width: "68px",
    textAlign: "right",
    color: tokens.colorNeutralForeground2,
    fontVariantNumeric: "tabular-nums",
  },
  formatChips: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "24px",
    padding: "0 9px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
    fontSize: "12px",
    lineHeight: "16px",
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      border: `1px solid ${tokens.colorNeutralStroke1Hover}`,
      color: tokens.colorNeutralForeground1,
    },
  },
  chipActive: {
    backgroundColor: tokens.colorBrandBackground2,
    border: `1px solid ${tokens.colorBrandStroke2}`,
    color: tokens.colorBrandForeground2,
    fontWeight: 600,
  },
  chipCount: {
    fontSize: "11px",
    opacity: 0.75,
    fontVariantNumeric: "tabular-nums",
  },
  scrollArea: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    padding: "10px 12px 14px",
    display: "flex",
    flexDirection: "column",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: "8px",
    "@container (min-width: 640px)": {
      gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
    },
  },
  actionBar: {
    flexShrink: 0,
    height: "46px",
    display: "flex",
    alignItems: "center",
    gap: "4px",
    padding: "0 10px",
    backgroundColor: tokens.colorNeutralBackground1,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
});

function enrichImages(images: ScannedImage[]): EnrichedImage[] {
  return images.map((img) => ({
    ...img,
    ext: fileExtension(filenameFromUrl(img.src)).toUpperCase() || "OTHER",
    area: img.naturalWidth * img.naturalHeight,
  }));
}

function collectFormats(images: EnrichedImage[]): FormatCount[] {
  const counts = new Map<string, number>();
  for (const img of images) {
    counts.set(img.ext, (counts.get(img.ext) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([format, count]) => ({ format, count }));
}

function sortKey(img: EnrichedImage, field: SortField): number {
  switch (field) {
    case "area": return img.area;
    case "width": return img.naturalWidth;
    case "height": return img.naturalHeight;
  }
}

export function ImagesPage({
  connected,
  onSendImages,
}: {
  connected: boolean;
  onSendImages: (images: ScannedImage[]) => Promise<boolean>;
}) {
  const styles = useStyles();
  const [images, setImages] = useState<ScannedImage[] | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [sort, setSort] = useState<ImageSort>({ field: "area", direction: "desc" });
  const [minWidth, setMinWidth] = useState(0);
  const [minHeight, setMinHeight] = useState(0);
  const [enabledFormats, setEnabledFormats] = useState<ReadonlySet<string> | null>(null);
  const [selectedSrcs, setSelectedSrcs] = useState<ReadonlySet<string>>(() => new Set());

  const scan = useCallback(async () => {
    setIsScanning(true);
    try {
      const result = await scanActiveTabImages();
      setImages(result);
      setSelectedSrcs(new Set());
      setEnabledFormats(null);
      setMinWidth(0);
      setMinHeight(0);
    } finally {
      setIsScanning(false);
    }
  }, []);

  useEffect(() => {
    void scan();
  }, [scan]);

  const enriched = useMemo(() => enrichImages(images ?? []), [images]);
  const maxWidth = useMemo(() => Math.max(1, ...enriched.map((img) => img.naturalWidth)), [enriched]);
  const maxHeight = useMemo(() => Math.max(1, ...enriched.map((img) => img.naturalHeight)), [enriched]);
  const formats = useMemo(() => collectFormats(enriched), [enriched]);

  const filteredImages = useMemo(() => {
    const sign = sort.direction === "desc" ? -1 : 1;
    return enriched
      .filter((img) => {
        if (img.naturalWidth < minWidth || img.naturalHeight < minHeight) {
          return false;
        }
        if (enabledFormats && !enabledFormats.has(img.ext)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => sign * (sortKey(a, sort.field) - sortKey(b, sort.field)));
  }, [enriched, minWidth, minHeight, enabledFormats, sort]);

  const selectedImages = useMemo(
    () => filteredImages.filter((img) => selectedSrcs.has(img.src)),
    [filteredImages, selectedSrcs],
  );
  const hasSelection = selectedImages.length > 0;
  const hasActiveFilter = minWidth > 0 || minHeight > 0 || enabledFormats !== null;

  function updateDimensions(src: string, w: number, h: number) {
    setImages((prev) => (prev ?? []).map((img) =>
      img.src === src ? { ...img, naturalWidth: w, naturalHeight: h } : img,
    ));
  }

  function toggleImage(src: string) {
    const visible = new Set(filteredImages.map((img) => img.src));
    setSelectedSrcs((current) => {
      const next = new Set([...current].filter((item) => visible.has(item)));
      if (next.has(src)) {
        next.delete(src);
      } else {
        next.add(src);
      }
      return next;
    });
  }

  function selectAll() {
    setSelectedSrcs(new Set(filteredImages.map((img) => img.src)));
  }

  function invertSelection() {
    setSelectedSrcs(new Set(filteredImages.filter((img) => !selectedSrcs.has(img.src)).map((img) => img.src)));
  }

  function toggleFormat(format: string) {
    setEnabledFormats((current) => {
      const allFormats = new Set(formats.map((item) => item.format));
      const next = new Set(current ?? allFormats);
      if (next.has(format)) {
        next.delete(format);
      } else {
        next.add(format);
      }
      return next.size === allFormats.size ? null : next;
    });
  }

  async function sendSelected() {
    if (!selectedImages.length) {
      return;
    }
    const ok = await onSendImages(selectedImages);
    if (ok) {
      setSelectedSrcs(new Set());
    }
  }

  const directionTooltip = sort.direction === "asc"
    ? chrome.i18n.getMessage("sortAscending")
    : chrome.i18n.getMessage("sortDescending");

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.toolbar}>
          <Button
            appearance="subtle"
            disabled={isScanning}
            icon={<ArrowSyncRegular />}
            size="small"
            onClick={() => void scan()}
          >
            {isScanning ? chrome.i18n.getMessage("scanning") : chrome.i18n.getMessage("rescan")}
          </Button>
          <span className={styles.countText}>
            {chrome.i18n.getMessage("itemCount", [String(filteredImages.length)])}
          </span>

          <div className={styles.spacer} />

          <Menu
            checkedValues={{ field: [sort.field] }}
            onCheckedValueChange={(_event, data) =>
              setSort((prev) => ({ ...prev, field: data.checkedItems[0] as SortField }))
            }
          >
            <MenuTrigger disableButtonEnhancement>
              <MenuButton appearance="subtle" size="small">
                {SORT_FIELD_LABELS[sort.field]}
              </MenuButton>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {(Object.keys(SORT_FIELD_LABELS) as SortField[]).map((field) => (
                  <MenuItemRadio key={field} name="field" value={field}>
                    {SORT_FIELD_LABELS[field]}
                  </MenuItemRadio>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>

          <Tooltip content={directionTooltip} relationship="label">
            <Button
              appearance="subtle"
              aria-label={directionTooltip}
              icon={sort.direction === "asc" ? <ArrowSortUpRegular /> : <ArrowSortDownRegular />}
              size="small"
              onClick={() => setSort((prev) => ({ ...prev, direction: prev.direction === "asc" ? "desc" : "asc" }))}
            />
          </Tooltip>

          <Tooltip content={chrome.i18n.getMessage("filterImagesTooltip")} relationship="label">
            <Button
              appearance={isFilterOpen || hasActiveFilter ? "primary" : "subtle"}
              aria-label={chrome.i18n.getMessage("filterImagesTooltip")}
              icon={<FilterRegular />}
              size="small"
              onClick={() => setIsFilterOpen((open) => !open)}
            />
          </Tooltip>
        </div>

        {isFilterOpen && (
          <div className={styles.filterPanel}>
            <div className={styles.sliderRow}>
              <Caption1 className={styles.sliderLabel}>{chrome.i18n.getMessage("filterWidthLabel")}</Caption1>
              <Slider
                className={styles.slider}
                max={maxWidth}
                min={0}
                size="small"
                step={Math.max(1, Math.round(maxWidth / 50))}
                value={minWidth}
                onChange={(_event, data) => setMinWidth(data.value)}
              />
              <Caption1 className={styles.sliderValue}>{minWidth > 0 ? `>= ${minWidth}px` : chrome.i18n.getMessage("filterAll")}</Caption1>
            </div>
            <div className={styles.sliderRow}>
              <Caption1 className={styles.sliderLabel}>{chrome.i18n.getMessage("filterHeightLabel")}</Caption1>
              <Slider
                className={styles.slider}
                max={maxHeight}
                min={0}
                size="small"
                step={Math.max(1, Math.round(maxHeight / 50))}
                value={minHeight}
                onChange={(_event, data) => setMinHeight(data.value)}
              />
              <Caption1 className={styles.sliderValue}>{minHeight > 0 ? `>= ${minHeight}px` : chrome.i18n.getMessage("filterAll")}</Caption1>
            </div>
            {formats.length > 0 && (
              <div className={styles.formatChips}>
                {formats.map(({ format, count }) => {
                  const isActive = !enabledFormats || enabledFormats.has(format);
                  return (
                    <button
                      key={format}
                      className={mergeClasses(styles.chip, isActive && styles.chipActive)}
                      type="button"
                      onClick={() => toggleFormat(format)}
                    >
                      <span>{format}</span>
                      <span className={styles.chipCount}>{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <div className={styles.scrollArea}>
        {images !== null && !isScanning && filteredImages.length === 0 ? (
          <EmptyState
            description={chrome.i18n.getMessage("emptyImagesDescription")}
            icon={<ImageRegular />}
            title={chrome.i18n.getMessage("emptyImagesTitle")}
          />
        ) : (
          <div className={styles.grid}>
            {filteredImages.map((img) => (
              <ImageCard
                key={img.src}
                ext={img.ext}
                image={img}
                selected={selectedSrcs.has(img.src)}
                onDimensionsLoaded={updateDimensions}
                onSelectedChange={() => toggleImage(img.src)}
              />
            ))}
          </div>
        )}
      </div>

      {filteredImages.length > 0 && (
        <div className={styles.actionBar}>
          <Tooltip content={chrome.i18n.getMessage("selectAll")} relationship="label">
            <Button
              appearance="subtle"
              aria-label={chrome.i18n.getMessage("selectAll")}
              icon={<CheckboxCheckedRegular />}
              size="small"
              onClick={selectAll}
            />
          </Tooltip>
          <Tooltip content={chrome.i18n.getMessage("invertSelection")} relationship="label">
            <Button
              appearance="subtle"
              aria-label={chrome.i18n.getMessage("invertSelection")}
              icon={<CheckboxIndeterminateRegular />}
              size="small"
              onClick={invertSelection}
            />
          </Tooltip>
          {hasSelection && (
            <Tooltip content={chrome.i18n.getMessage("clearSelection")} relationship="label">
              <Button
                appearance="subtle"
                aria-label={chrome.i18n.getMessage("clearSelection")}
                icon={<DismissRegular />}
                size="small"
                onClick={() => setSelectedSrcs(new Set())}
              />
            </Tooltip>
          )}
          <div className={styles.spacer} />
          <Button
            appearance="primary"
            disabled={!connected || !hasSelection}
            icon={<ArrowDownloadRegular />}
            size="small"
            onClick={() => void sendSelected()}
          >
            {`${chrome.i18n.getMessage("download")} (${selectedImages.length})`}
          </Button>
        </div>
      )}
    </div>
  );
}
