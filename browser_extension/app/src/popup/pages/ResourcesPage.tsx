import type {SelectTabData} from "@fluentui/react-components";
import {
  Button,
  makeStyles,
  Menu,
  MenuButton,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  mergeClasses,
  SearchBox,
  Tab,
  TabList,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowSortDownRegular,
  ArrowSortUpRegular,
  CheckboxCheckedRegular,
  CheckboxIndeterminateRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  DeleteRegular,
  DismissRegular,
  FilterDismissRegular,
  MergeRegular,
  MoreHorizontalRegular,
  MultiselectLtrRegular,
  SearchRegular,
  TabDesktopRegular,
  WindowMultipleRegular,
} from "@fluentui/react-icons";
import {useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type JSX} from "react";

import {
  buildInvertedSelection,
  buildResourceView,
  mergeBlockReason,
  primaryResourceCount,
  updateSelection,
  type MergeBlockReason,
  type Resource,
} from "../../models/resource";
import type {
  ResourceCollectionState,
  ResourceKind,
  ResourceScope,
  ResourceSort,
  ResourceSortField,
  SendMode,
} from "../../shared/types";
import {toHost} from "../../shared/url";
import {EmptyState} from "../components/EmptyState";
import {ResourceCard, type CardSelection} from "../components/ResourceCard";
import type {ToastIntent} from "../components/ToastHost";
import {useResourceProbe} from "../resource-probe";

export interface ResourcesPageProps {
  currentResources: Resource[];
  otherResources: Resource[];
  thumbnails: Record<string, string>;
  resourceState: ResourceCollectionState;
  isConnected: boolean;
  isResourceBusy: (resourceId: string) => boolean;
  onSendResources: (ids: string[], options?: { mode?: SendMode; variantUrl?: string }) => Promise<boolean>;
  onRemoveResources: (options: { ids?: string[]; scope?: ResourceScope; isSentOnly?: boolean }) => Promise<boolean>;
  onToast: (message: string, intent?: ToastIntent) => void;
}

const SORT_STORAGE_KEY = "gd4bResourceSort";
const DEFAULT_SORT: ResourceSort = { field: "time", direction: "desc" };

const KIND_LABELS: Record<ResourceKind | "all", string> = {
  all: chrome.i18n.getMessage("filterAll"),
  video: chrome.i18n.getMessage("filterVideo"),
  audio: chrome.i18n.getMessage("filterAudio"),
  pdf: chrome.i18n.getMessage("filterPdf"),
  image: chrome.i18n.getMessage("filterImage"),
  archive: chrome.i18n.getMessage("filterArchive"),
  document: chrome.i18n.getMessage("filterDocument"),
  spreadsheet: chrome.i18n.getMessage("filterSpreadsheet"),
  other: chrome.i18n.getMessage("filterOther"),
};

const SORT_FIELD_LABELS: Record<ResourceSortField, string> = {
  time: chrome.i18n.getMessage("sortByCapturedAt"),
  resolution: chrome.i18n.getMessage("sortByResolution"),
  duration: chrome.i18n.getMessage("sortByDuration"),
  size: chrome.i18n.getMessage("sortBySize"),
  name: chrome.i18n.getMessage("sortByName"),
};

function isResourceSort(value: unknown): value is ResourceSort {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { field, direction } = value as Record<string, unknown>;
  return typeof field === "string" && Object.hasOwn(SORT_FIELD_LABELS, field)
    && (direction === "asc" || direction === "desc");
}

function toEmptyCopy(scope: ResourceScope, state: ResourceCollectionState): { title: string; description: string } {
  if (scope === "other") {
    return {
      title: chrome.i18n.getMessage("emptyOtherResourcesTitle"),
      description: chrome.i18n.getMessage("emptyOtherResourcesDescription"),
    };
  }
  if (state === "restoring") {
    return {
      title: chrome.i18n.getMessage("restoringResourcesTitle"),
      description: chrome.i18n.getMessage("restoringResourcesDescription"),
    };
  }
  if (state === "unavailable") {
    return {
      title: chrome.i18n.getMessage("resourceBridgeUnavailableTitle"),
      description: chrome.i18n.getMessage("resourceBridgeUnavailableDescription"),
    };
  }
  return {
    title: chrome.i18n.getMessage("emptyCurrentResourcesTitle"),
    description: chrome.i18n.getMessage("emptyCurrentResourcesDescription"),
  };
}

function toMergeTooltip(isConnected: boolean, blockReason: MergeBlockReason | null): string {
  if (!isConnected) {
    return chrome.i18n.getMessage("offlineCannotMerge");
  }
  switch (blockReason) {
    case "count":
      return chrome.i18n.getMessage("mergeBlockCount");
    case "unsupported":
      return chrome.i18n.getMessage("mergeBlockUnsupported");
    case "same_role":
      return chrome.i18n.getMessage("mergeBlockSameRole");
    default:
      return chrome.i18n.getMessage("mergeSelectedTooltip");
  }
}

function toCardSelection(resource: Resource, selection: ReadonlySet<string> | null): CardSelection | undefined {
  if (selection === null) {
    return undefined;
  }
  const hasSelf = selection.has(resource.id);
  const hasAudio = Boolean(resource.pairedAudio && selection.has(resource.pairedAudio.id));
  if (hasSelf && hasAudio) {
    return "both";
  }
  if (hasSelf) {
    return "self";
  }
  if (hasAudio) {
    return "audio";
  }
  return "none";
}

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
  commandBar: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    height: "40px",
    padding: "0 10px 0 6px",
  },
  scopeTabs: {
    minWidth: 0,
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  tabCount: {
    marginLeft: "4px",
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: "tabular-nums",
  },
  spacer: {
    flex: 1,
    minWidth: "4px",
  },
  searchRow: {
    display: "flex",
    alignItems: "center",
    padding: "0 10px 8px 12px",
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
  },
  chipStrip: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "8px 12px 2px",
    backgroundColor: tokens.colorNeutralBackground2,
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  filterChip: {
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
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "background-color, border-color, color",
    transitionDuration: tokens.durationFast,
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      border: `1px solid ${tokens.colorNeutralStroke1Hover}`,
      color: tokens.colorNeutralForeground1,
    },
  },
  filterChipActive: {
    backgroundColor: tokens.colorBrandBackground2,
    border: `1px solid ${tokens.colorBrandStroke2}`,
    color: tokens.colorBrandForeground2,
    fontWeight: 600,
    "&:hover": {
      backgroundColor: tokens.colorBrandBackground2Hover,
      border: `1px solid ${tokens.colorBrandStroke1}`,
      color: tokens.colorBrandForeground2Hover,
    },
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
    padding: "8px 12px 14px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "8px",
    "@container (min-width: 740px)": {
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    },
  },
  partsHeader: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    width: "100%",
    padding: "6px 4px 2px",
    border: "none",
    backgroundColor: "transparent",
    color: tokens.colorNeutralForeground2,
    fontSize: "12px",
    fontWeight: 600,
    cursor: "pointer",
    "&:hover": {
      color: tokens.colorNeutralForeground1,
    },
  },
  partsHint: {
    marginLeft: "auto",
    fontSize: "11px",
    fontWeight: 400,
    color: tokens.colorNeutralForeground3,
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
  selectionSummary: {
    flex: 1,
    minWidth: 0,
    fontSize: "12px",
    color: tokens.colorNeutralForeground2,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    paddingLeft: "4px",
  },
  hiddenCountHint: {
    marginLeft: "4px",
    color: tokens.colorNeutralForeground3,
  },
});

export function ResourcesPage({
  currentResources,
  otherResources,
  thumbnails,
  resourceState,
  isConnected,
  isResourceBusy,
  onSendResources,
  onRemoveResources,
  onToast,
}: ResourcesPageProps): JSX.Element {
  const styles = useStyles();
  const [scope, setScope] = useState<ResourceScope>("current");
  const [kind, setKind] = useState<ResourceKind | "all">("all");
  const [searchText, setSearchText] = useState<string | null>(null);
  const deferredText = useDeferredValue(searchText ?? "");
  const [sort, setSort] = useState<ResourceSort>(DEFAULT_SORT);
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [isStreamPartsExpanded, setStreamPartsExpanded] = useState(false);
  const [isSendingSelected, setIsSendingSelected] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const scopedResources = scope === "current" ? currentResources : otherResources;
  const view = useMemo(
    () => buildResourceView(scopedResources, { kind, text: deferredText, sort }),
    [scopedResources, kind, deferredText, sort],
  );
  const currentPrimaryCount = useMemo(() => primaryResourceCount(currentResources), [currentResources]);
  const otherPrimaryCount = useMemo(() => primaryResourceCount(otherResources), [otherResources]);
  const resourceIds = useMemo(() => new Set(scopedResources.map((r) => r.id)), [scopedResources]);

  const probingIds = useResourceProbe(scrollAreaRef, scope, view.resources);

  useEffect(() => {
    void chrome.storage.local
      .get(SORT_STORAGE_KEY)
      .then((stored) => {
        const value = stored[SORT_STORAGE_KEY];
        if (isResourceSort(value)) {
          setSort(value);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      setSearchText((current) => current ?? "");
      searchInputRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const isSearchOpen = searchText !== null;
  useEffect(() => {
    if (isSearchOpen) {
      searchInputRef.current?.focus();
    }
  }, [isSearchOpen]);

  useEffect(() => {
    setSelection((current) => {
      if (current === null) {
        return null;
      }
      const next = new Set([...current].filter((id) => resourceIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [resourceIds]);

  useEffect(() => {
    if (expandedId && !resourceIds.has(expandedId)) {
      setExpandedId(null);
    }
  }, [expandedId, resourceIds]);

  const isMultiSelect = selection !== null;
  const visibleResources = isStreamPartsExpanded ? [...view.resources, ...view.streamParts] : view.resources;
  const visibleSelectableIds = new Set<string>();
  for (const resource of visibleResources) {
    visibleSelectableIds.add(resource.id);
    if (resource.pairedAudio && resourceIds.has(resource.pairedAudio.id)) {
      visibleSelectableIds.add(resource.pairedAudio.id);
    }
  }

  const selectedResources = selection ? scopedResources.filter((r) => selection.has(r.id)) : [];
  const sendableIds = selectedResources
    .filter((r) => isConnected || r.url.startsWith("blob:"))
    .map((r) => r.id);
  const hiddenSelectedCount = selectedResources.filter((r) => !visibleSelectableIds.has(r.id)).length;
  const streamPartsSelectedCount = selection
    ? view.streamParts.filter((r) => selection.has(r.id)).length
    : 0;

  const blockReason = mergeBlockReason(selectedResources);
  const canMerge = isConnected && blockReason === null && !isSendingSelected;
  const canSendSelected = !isSendingSelected && sendableIds.length > 0;
  const hasFilters = kind !== "all" || deferredText.trim().length > 0;

  function saveSort(next: ResourceSort): void {
    setSort(next);
    void chrome.storage.local.set({ [SORT_STORAGE_KEY]: next });
  }

  const onToggleExpand = useCallback((resourceId: string): void => {
    setExpandedId((current) => (current === resourceId ? null : resourceId));
  }, []);

  const onCardSend = useCallback(
    (ids: string[], options?: { mode?: SendMode; variantUrl?: string }): void => {
      void onSendResources(ids, options);
    },
    [onSendResources],
  );

  const onCardRemove = useCallback(
    (resourceId: string): void => {
      void onRemoveResources({ ids: [resourceId] });
    },
    [onRemoveResources],
  );

  const onCopyUrl = useCallback(
    (url: string): void => {
      void navigator.clipboard.writeText(url)
        .then(() => onToast(chrome.i18n.getMessage("linkCopied"), "success"))
        .catch(() => onToast(chrome.i18n.getMessage("errorCopyFailed"), "error"));
    },
    [onToast],
  );

  const onSelectedChange = useCallback(
    (ids: string[], isChecked: boolean): void => {
      setSelection((current) => updateSelection(current ?? new Set(), scopedResources, ids, isChecked));
    },
    [scopedResources],
  );

  async function submitSelection(ids: string[], mode: SendMode): Promise<void> {
    setIsSendingSelected(true);
    try {
      if (await onSendResources(ids, { mode })) {
        setSelection(null);
      }
    } finally {
      setIsSendingSelected(false);
    }
  }

  function renderCard(resource: Resource): JSX.Element {
    const pairedAudio = resource.pairedAudio;
    const subtitleHint = view.disambiguatorById.get(resource.id)
      || (scope === "other" ? toHost(resource.pageUrl) : undefined);

    return (
      <ResourceCard
        key={resource.id}
        isBusy={isResourceBusy(resource.id) || Boolean(pairedAudio && isResourceBusy(pairedAudio.id))}
        isConnected={isConnected}
        isAbsorbedAudio={kind === "audio" && view.absorbedAudioIds.has(resource.id)}
        isExpanded={expandedId === resource.id}
        isProbing={probingIds.has(resource.id)}
        resource={resource}
        selection={toCardSelection(resource, selection)}
        subtitleHint={subtitleHint}
        thumbnailUrl={resource.thumbnailId ? thumbnails[resource.thumbnailId] : undefined}
        onCopyUrl={onCopyUrl}
        onRemove={onCardRemove}
        onSelectedChange={onSelectedChange}
        onSend={onCardSend}
        onToggleExpand={onToggleExpand}
      />
    );
  }

  function renderScrollContent(): JSX.Element {
    if (scopedResources.length === 0) {
      const emptyState = toEmptyCopy(scope, resourceState);
      return (
        <EmptyState
          icon={scope === "current" ? <TabDesktopRegular /> : <WindowMultipleRegular />}
          title={emptyState.title}
          description={emptyState.description}
        />
      );
    }
    if (view.resources.length + view.streamParts.length === 0) {
      return (
        <EmptyState
          icon={<FilterDismissRegular />}
          title={chrome.i18n.getMessage("noMatchingResourcesTitle")}
          description={chrome.i18n.getMessage("noMatchingResourcesDescription")}
          action={hasFilters ? (
            <Button
              appearance="subtle"
              size="small"
              onClick={() => {
                setKind("all");
                setSearchText(null);
              }}
            >
              {chrome.i18n.getMessage("clearFilters")}
            </Button>
          ) : undefined}
        />
      );
    }
    return (
      <>
        {view.resources.length > 0 && (
          <section className={styles.grid}>
            {view.resources.map(renderCard)}
          </section>
        )}

        {view.streamParts.length > 0 && (
          <section>
            <button
              aria-expanded={isStreamPartsExpanded}
              className={styles.partsHeader}
              type="button"
              onClick={() => setStreamPartsExpanded((open) => !open)}
            >
              {isStreamPartsExpanded ? <ChevronDownRegular fontSize={14} /> : <ChevronRightRegular fontSize={14} />}
              <span>
                {chrome.i18n.getMessage("streamPartsTitle", [String(view.streamParts.length)])}
                {streamPartsSelectedCount > 0 ? ` (${streamPartsSelectedCount})` : ""}
              </span>
              <span className={styles.partsHint}>{chrome.i18n.getMessage("streamPartsHint")}</span>
            </button>
            {isStreamPartsExpanded && (
              <div className={styles.grid}>
                {view.streamParts.map(renderCard)}
              </div>
            )}
          </section>
        )}
      </>
    );
  }

  const directionTooltip = chrome.i18n.getMessage(sort.direction === "asc" ? "sortAscending" : "sortDescending");
  const multiSelectLabel = chrome.i18n.getMessage(isMultiSelect ? "exitMultiSelect" : "multiSelect");

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.commandBar}>
          <TabList
            appearance="subtle"
            className={styles.scopeTabs}
            selectedValue={scope}
            size="small"
            onTabSelect={(_, data: SelectTabData) => {
              setScope(data.value as ResourceScope);
              setKind("all");
              setSelection(null);
              setExpandedId(null);
              setStreamPartsExpanded(false);
            }}
          >
            <Tab value="current">
              {chrome.i18n.getMessage("currentPage")}
              <span className={styles.tabCount}>{currentPrimaryCount}</span>
            </Tab>
            <Tab value="other">
              {chrome.i18n.getMessage("otherPages")}
              <span className={styles.tabCount}>{otherPrimaryCount}</span>
            </Tab>
          </TabList>

          <div className={styles.spacer} />

          <Tooltip content={chrome.i18n.getMessage("searchResourcesPlaceholder")} relationship="label">
            <Button
              appearance={isSearchOpen ? "primary" : "subtle"}
              aria-label={chrome.i18n.getMessage("searchResourcesPlaceholder")}
              icon={<SearchRegular />}
              size="small"
              onClick={() => setSearchText((current) => (current === null ? "" : null))}
            />
          </Tooltip>

          <Menu
            checkedValues={{ field: [sort.field] }}
            onCheckedValueChange={(_, data) =>
              saveSort({ ...sort, field: data.checkedItems[0] as ResourceSortField })
            }
          >
            <MenuTrigger disableButtonEnhancement>
              <MenuButton appearance="subtle" size="small">
                {SORT_FIELD_LABELS[sort.field]}
              </MenuButton>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {(Object.keys(SORT_FIELD_LABELS) as ResourceSortField[]).map((field) => (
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
              onClick={() => saveSort({ ...sort, direction: sort.direction === "asc" ? "desc" : "asc" })}
            />
          </Tooltip>

          <Tooltip content={multiSelectLabel} relationship="label">
            <Button
              appearance={isMultiSelect ? "primary" : "subtle"}
              aria-label={multiSelectLabel}
              icon={<MultiselectLtrRegular />}
              size="small"
              onClick={() => setSelection((current) => (current === null ? new Set() : null))}
            />
          </Tooltip>

          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Tooltip content={chrome.i18n.getMessage("moreOptions")} relationship="label">
                <Button
                  appearance="subtle"
                  aria-label={chrome.i18n.getMessage("moreOptions")}
                  icon={<MoreHorizontalRegular />}
                  size="small"
                />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem
                  disabled={view.sentCount === 0}
                  icon={<DeleteRegular />}
                  secondaryContent={String(view.sentCount)}
                  onClick={() => void onRemoveResources({ scope, isSentOnly: true })}
                >
                  {chrome.i18n.getMessage("clearSentResources")}
                </MenuItem>
                <MenuItem
                  disabled={scopedResources.length === 0}
                  icon={<DeleteRegular />}
                  secondaryContent={String(scopedResources.length)}
                  onClick={() => void onRemoveResources({ scope })}
                >
                  {chrome.i18n.getMessage("clearCurrentScope")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>

        {isSearchOpen && (
          <div className={styles.searchRow}>
            <SearchBox
              ref={searchInputRef}
              className={styles.searchBox}
              placeholder={chrome.i18n.getMessage("searchResourcesPlaceholder")}
              size="small"
              value={searchText}
              onChange={(_, data) => setSearchText(data.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSearchText(null);
                }
              }}
            />
          </div>
        )}
      </div>

      {view.kindCounts.length > 2 && (
        <div className={styles.chipStrip} role="tablist">
          {view.kindCounts.map((item) => {
            const isActive = kind === item.kind;
            return (
              <button
                key={item.kind}
                aria-selected={isActive}
                className={mergeClasses(styles.filterChip, isActive && styles.filterChipActive)}
                role="tab"
                type="button"
                onClick={() => setKind(item.kind)}
              >
                <span>{KIND_LABELS[item.kind]}</span>
                {item.kind !== "all" && <span className={styles.chipCount}>{item.count}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div ref={scrollAreaRef} className={styles.scrollArea}>
        {renderScrollContent()}
      </div>

      {isMultiSelect && (
        <div className={styles.actionBar}>
          <Tooltip content={chrome.i18n.getMessage("selectAll")} relationship="label">
            <Button
              appearance="subtle"
              aria-label={chrome.i18n.getMessage("selectAll")}
              icon={<CheckboxCheckedRegular />}
              size="small"
              onClick={() => setSelection(new Set([...selection, ...visibleSelectableIds]))}
            />
          </Tooltip>
          <Tooltip content={chrome.i18n.getMessage("invertSelection")} relationship="label">
            <Button
              appearance="subtle"
              aria-label={chrome.i18n.getMessage("invertSelection")}
              icon={<CheckboxIndeterminateRegular />}
              size="small"
              onClick={() => setSelection((current) => buildInvertedSelection(current ?? new Set(), visibleResources, scopedResources))}
            />
          </Tooltip>
          <span className={styles.selectionSummary}>
            {chrome.i18n.getMessage("selectedSummary", [String(selectedResources.length)])}
            {hiddenSelectedCount > 0 && (
              <span className={styles.hiddenCountHint}>
                {chrome.i18n.getMessage("hiddenSelectedCount", [String(hiddenSelectedCount)])}
              </span>
            )}
          </span>
          <Tooltip content={toMergeTooltip(isConnected, blockReason)} relationship="label">
            <Button
              appearance="subtle"
              disabledFocusable={!canMerge}
              icon={<MergeRegular />}
              size="small"
              onClick={() => {
                if (canMerge) {
                  void submitSelection(selectedResources.map((r) => r.id), "merge");
                }
              }}
            >
              {chrome.i18n.getMessage("merge")}
            </Button>
          </Tooltip>
          <Button
            appearance="primary"
            disabled={!canSendSelected}
            icon={<ArrowDownloadRegular />}
            size="small"
            onClick={() => {
              if (canSendSelected) {
                void submitSelection(sendableIds, "auto");
              }
            }}
          >
            {`${chrome.i18n.getMessage("download")} (${sendableIds.length})`}
          </Button>
          <Tooltip content={chrome.i18n.getMessage("exitMultiSelect")} relationship="label">
            <Button
              appearance="subtle"
              aria-label={chrome.i18n.getMessage("exitMultiSelect")}
              icon={<DismissRegular />}
              size="small"
              onClick={() => setSelection(null)}
            />
          </Tooltip>
        </div>
      )}
    </div>
  );
}
