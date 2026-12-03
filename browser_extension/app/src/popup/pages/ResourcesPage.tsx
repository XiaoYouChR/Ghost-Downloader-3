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
import {useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from "react";

import type {
  PopupResource,
  ResourceCollectionState,
  ResourceKind,
  ResourceScope,
  ResourceSort,
  ResourceSortField,
  SortDirection,
} from "../../shared/types";
import {canProbeResource, domainFromUrl, mergeBlockReason, type MergeBlockReason} from "../../shared/utils";
import {EmptyState} from "../components/EmptyState";
import {ResourceCard, type CardSelection} from "../components/ResourceCard";
import type {ToastIntent} from "../components/ToastHost";
import {probeResource} from "../resource-probe";
import {buildResourceView, primaryResourceCount} from "../resource-view";

const PROBE_CONCURRENCY = 2;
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

const SORT_DIRECTION_LABELS: Record<SortDirection, string> = {
  asc: chrome.i18n.getMessage("sortAscending"),
  desc: chrome.i18n.getMessage("sortDescending"),
};

function isResourceSort(value: unknown): value is ResourceSort {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { field, direction } = value as Record<string, unknown>;
  return typeof field === "string" && Object.hasOwn(SORT_FIELD_LABELS, field)
    && typeof direction === "string" && Object.hasOwn(SORT_DIRECTION_LABELS, direction);
}

function emptyCopy(scope: ResourceScope, state: ResourceCollectionState) {
  if (scope === "current" && state === "restoring") {
    return {
      title: chrome.i18n.getMessage("restoringResourcesTitle"),
      description: chrome.i18n.getMessage("restoringResourcesDescription"),
    };
  }
  if (scope === "current" && state === "unavailable") {
    return {
      title: chrome.i18n.getMessage("resourceBridgeUnavailableTitle"),
      description: chrome.i18n.getMessage("resourceBridgeUnavailableDescription"),
    };
  }
  if (scope === "current") {
    return {
      title: chrome.i18n.getMessage("emptyCurrentResourcesTitle"),
      description: chrome.i18n.getMessage("emptyCurrentResourcesDescription"),
    };
  }
  return {
    title: chrome.i18n.getMessage("emptyOtherResourcesTitle"),
    description: chrome.i18n.getMessage("emptyOtherResourcesDescription"),
  };
}

function mergeTooltipFor(connected: boolean, blockReason: MergeBlockReason | null): string {
  if (!connected) {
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

function cardSelectionOf(
  resource: PopupResource,
  pairedAudio: PopupResource | undefined,
  selection: ReadonlySet<string> | null,
): CardSelection | undefined {
  if (selection === null) {
    return undefined;
  }
  const hasSelf = selection.has(resource.id);
  const hasAudio = Boolean(pairedAudio && selection.has(pairedAudio.id));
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
  connected,
  isResourceBusy,
  onSendResource,
  onSendResources,
  onMergeResources,
  onRemoveResources,
  onToast,
}: {
  currentResources: PopupResource[];
  otherResources: PopupResource[];
  thumbnails: Record<string, string>;
  resourceState: ResourceCollectionState;
  connected: boolean;
  isResourceBusy: (resourceId: string) => boolean;
  onSendResource: (resourceId: string, variantUrl?: string) => void;
  onSendResources: (resourceIds: string[]) => Promise<boolean>;
  onMergeResources: (resourceIds: string[]) => Promise<boolean>;
  onRemoveResources: (resourceIds: string[]) => Promise<boolean>;
  onToast: (message: string, intent?: ToastIntent) => void;
}) {
  const styles = useStyles();
  const [scope, setScope] = useState<ResourceScope>("current");
  const [kind, setKind] = useState<ResourceKind | "all">("all");
  const [searchText, setSearchText] = useState<string | null>(null);
  const deferredText = useDeferredValue(searchText ?? "");
  const [sort, setSort] = useState<ResourceSort>(DEFAULT_SORT);
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [isStreamPartsExpanded, setStreamPartsExpanded] = useState(false);
  const [probingIds, setProbingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [isSendingSelected, setIsSendingSelected] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const probeRef = useRef({
    queue: [] as string[],
    inFlight: new Map<string, AbortController>(),
    attempted: new Set<string>(),
  });

  const scopedResources = scope === "current" ? currentResources : otherResources;
  const view = useMemo(
    () => buildResourceView(scopedResources, { kind, text: deferredText, sort }),
    [scopedResources, kind, deferredText, sort],
  );
  const currentPrimaryCount = useMemo(
    () => (scope === "current" ? view.primaryCount : primaryResourceCount(currentResources)),
    [scope, view.primaryCount, currentResources],
  );
  const otherPrimaryCount = useMemo(
    () => (scope === "other" ? view.primaryCount : primaryResourceCount(otherResources)),
    [scope, view.primaryCount, otherResources],
  );

  const resourceById = useMemo(() => {
    const map = new Map<string, PopupResource>();
    for (const resource of scopedResources) {
      map.set(resource.id, resource);
    }
    return map;
  }, [scopedResources]);

  const resourceByIdRef = useRef(resourceById);
  resourceByIdRef.current = resourceById;

  const drainProbeQueue = useCallback(() => {
    const state = probeRef.current;
    while (state.inFlight.size < PROBE_CONCURRENCY && state.queue.length > 0) {
      const resourceId = state.queue.shift()!;
      if (state.attempted.has(resourceId)) {
        continue;
      }
      const resource = resourceByIdRef.current.get(resourceId);
      if (!resource || !canProbeResource(resource)) {
        continue;
      }
      state.attempted.add(resourceId);
      const controller = new AbortController();
      state.inFlight.set(resourceId, controller);
      setProbingIds((prev) => {
        const next = new Set(prev);
        next.add(resourceId);
        return next;
      });
      void probeResource(resource, controller.signal).finally(() => {
        if (state.inFlight.get(resourceId) !== controller) {
          return;
        }
        state.inFlight.delete(resourceId);
        setProbingIds((prev) => {
          if (!prev.has(resourceId)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(resourceId);
          return next;
        });
        drainProbeQueue();
      });
    }
  }, []);

  useEffect(() => {
    const state = probeRef.current;
    return () => {
      state.queue.length = 0;
      for (const controller of state.inFlight.values()) {
        controller.abort();
      }
      state.inFlight.clear();
    };
  }, []);

  useEffect(() => {
    const state = probeRef.current;
    state.queue.length = 0;
    for (const [id, controller] of state.inFlight) {
      controller.abort();
      state.attempted.delete(id);
    }
    state.inFlight.clear();
    setProbingIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [scope]);

  useEffect(() => {
    const root = scrollAreaRef.current;
    if (!root || typeof IntersectionObserver === "undefined") {
      return;
    }
    probeRef.current.queue.length = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        const state = probeRef.current;
        let added = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const target = entry.target as HTMLElement;
          const id = target.dataset.probeId;
          observer.unobserve(target);
          if (!id || state.attempted.has(id) || state.queue.includes(id)) {
            continue;
          }
          state.queue.push(id);
          added = true;
        }
        if (added) {
          drainProbeQueue();
        }
      },
      { root, rootMargin: "160px 0px", threshold: 0.01 },
    );
    for (const el of root.querySelectorAll<HTMLElement>("[data-probe-id]")) {
      const id = el.dataset.probeId;
      if (id && !probeRef.current.attempted.has(id)) {
        observer.observe(el);
      }
    }
    return () => observer.disconnect();
  }, [view.resources, scope, drainProbeQueue]);

  useEffect(() => {
    void chrome.storage.local
      .get(SORT_STORAGE_KEY)
      .then((stored) => {
        const value = stored[SORT_STORAGE_KEY];
        if (isResourceSort(value)) {
          setSort(value);
        }
      })
      .catch(() => {
        // Keep the default sort when storage is unavailable.
      });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const isSearchOpen = searchText !== null;
  useEffect(() => {
    if (isSearchOpen) {
      searchInputRef.current?.focus();
    }
  }, [isSearchOpen]);

  // Keep selections across filter changes, dropping only resources removed from this scope.
  useEffect(() => {
    setSelection((current) => {
      if (current === null) {
        return null;
      }
      const next = new Set([...current].filter((id) => resourceById.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [resourceById]);

  useEffect(() => {
    if (expandedId && !resourceById.has(expandedId)) {
      setExpandedId(null);
    }
  }, [expandedId, resourceById]);

  const isMultiSelect = selection !== null;
  const isViewEmpty = view.resources.length + view.streamParts.length === 0;
  const visibleResources = useMemo(() => {
    if (!isStreamPartsExpanded) {
      return view.resources;
    }
    return [...view.resources, ...view.streamParts];
  }, [view.resources, view.streamParts, isStreamPartsExpanded]);

  const visibleSelectableIds = useMemo(() => {
    const ids = new Set<string>();
    for (const resource of visibleResources) {
      ids.add(resource.id);
      if (resource.pairedAudioId && resourceById.has(resource.pairedAudioId)) {
        ids.add(resource.pairedAudioId);
      }
    }
    return ids;
  }, [visibleResources, resourceById]);

  const selectedResources = useMemo(
    () => (selection ? scopedResources.filter((resource) => selection.has(resource.id)) : []),
    [scopedResources, selection],
  );
  const hiddenSelectedCount = useMemo(
    () => selectedResources.filter((resource) => !visibleSelectableIds.has(resource.id)).length,
    [selectedResources, visibleSelectableIds],
  );
  const streamPartsSelectedCount = useMemo(
    () => (selection ? view.streamParts.filter((resource) => selection.has(resource.id)).length : 0),
    [view.streamParts, selection],
  );

  const sentScopedIds = useMemo(() => {
    const protectedAudioIds = new Set<string>();
    for (const resource of scopedResources) {
      if (!resource.sentToDesktopAt && resource.pairedAudioId) {
        protectedAudioIds.add(resource.pairedAudioId);
      }
    }
    return scopedResources
      .filter((resource) => Boolean(resource.sentToDesktopAt) && !protectedAudioIds.has(resource.id))
      .map((resource) => resource.id);
  }, [scopedResources]);

  const blockReason = mergeBlockReason(selectedResources);
  const canMerge = connected && blockReason === null && !isSendingSelected;
  const sendableSelectedCount = connected
    ? selectedResources.length
    : selectedResources.filter((resource) => resource.url.startsWith("blob:")).length;
  const canSendSelected = !isSendingSelected && sendableSelectedCount > 0;
  const mergeTooltip = mergeTooltipFor(connected, blockReason);
  const emptyState = emptyCopy(scope, resourceState);
  const hasFilters = kind !== "all" || deferredText.trim().length > 0;

  function saveSort(next: ResourceSort) {
    setSort(next);
    void chrome.storage.local.set({ [SORT_STORAGE_KEY]: next });
  }

  function clearFilters() {
    setKind("all");
    setSearchText(null);
  }

  const toggleExpand = useCallback((resourceId: string) => {
    setExpandedId((current) => (current === resourceId ? null : resourceId));
  }, []);

  const removeResource = useCallback((resourceId: string) => {
    const resource = resourceByIdRef.current.get(resourceId);
    const pairedAudioId = resource?.pairedAudioId;
    if (!pairedAudioId || !resourceByIdRef.current.has(pairedAudioId)) {
      void onRemoveResources([resourceId]);
      return;
    }
    const isShared = Array.from(resourceByIdRef.current.values()).some(
      (item) => item.id !== resourceId && item.pairedAudioId === pairedAudioId,
    );
    void onRemoveResources(isShared ? [resourceId] : [resourceId, pairedAudioId]);
  }, [onRemoveResources]);

  const copyUrl = useCallback((url: string) => {
    void navigator.clipboard.writeText(url)
      .then(() => onToast(chrome.i18n.getMessage("linkCopied"), "success"))
      .catch(() => onToast(chrome.i18n.getMessage("errorCopyFailed"), "error"));
  }, [onToast]);

  const updateSelection = useCallback((ids: string[], checked: boolean) => {
    setSelection((current) => {
      const next = new Set(current ?? []);
      if (checked) {
        for (const id of ids) {
          next.add(id);
        }
        return next;
      }
      if (ids.length === 2) {
        const [videoId, audioId] = ids;
        next.delete(videoId);
        const isAudioStillNeeded = [...next].some(
          (id) => resourceByIdRef.current.get(id)?.pairedAudioId === audioId,
        );
        if (!isAudioStillNeeded) {
          next.delete(audioId);
        }
        return next;
      }
      for (const id of ids) {
        next.delete(id);
      }
      return next;
    });
  }, []);

  function selectAll() {
    setSelection(new Set([...(selection ?? []), ...visibleSelectableIds]));
  }

  function invertSelection() {
    const prev = selection ?? new Set<string>();
    const toAddVideos = new Set<string>();
    const toRemoveVideos = new Set<string>();
    const toAddAudios = new Set<string>();
    const toRemoveAudios = new Set<string>();

    for (const resource of visibleResources) {
      const audioId = resource.pairedAudioId && resourceById.has(resource.pairedAudioId)
        ? resource.pairedAudioId
        : null;
      if (audioId) {
        if (prev.has(resource.id) && prev.has(audioId)) {
          toRemoveVideos.add(resource.id);
          toRemoveAudios.add(audioId);
        } else {
          toAddVideos.add(resource.id);
          toAddAudios.add(audioId);
        }
      } else if (prev.has(resource.id)) {
        toRemoveVideos.add(resource.id);
      } else {
        toAddVideos.add(resource.id);
      }
    }

    const next = new Set(prev);
    for (const id of toRemoveVideos) {
      next.delete(id);
    }
    for (const id of toAddVideos) {
      next.add(id);
    }
    for (const id of toAddAudios) {
      next.add(id);
    }
    for (const audioId of toRemoveAudios) {
      if (toAddAudios.has(audioId)) {
        continue;
      }
      const isStillReferenced = [...next].some((id) => resourceById.get(id)?.pairedAudioId === audioId);
      if (!isStillReferenced) {
        next.delete(audioId);
      }
    }
    setSelection(next);
  }

  async function sendSelected() {
    if (!selection || isSendingSelected) {
      return;
    }
    const sendable = connected
      ? selectedResources
      : selectedResources.filter((resource) => resource.url.startsWith("blob:"));
    if (sendable.length === 0) {
      return;
    }

    const mergedPairs: Array<[string, string]> = [];
    const consumedAudioIds = new Set<string>();
    const pairedVideoIds = new Set<string>();

    if (connected) {
      for (const resource of sendable) {
        const audioId = resource.pairedAudioId;
        if (audioId && selection.has(audioId) && resourceById.has(audioId)) {
          mergedPairs.push([resource.id, audioId]);
          pairedVideoIds.add(resource.id);
          consumedAudioIds.add(audioId);
        }
      }
    }

    const standaloneIds = sendable
      .filter((resource) => !pairedVideoIds.has(resource.id) && !consumedAudioIds.has(resource.id))
      .map((resource) => resource.id);

    setIsSendingSelected(true);
    try {
      let allOk = true;
      for (const pair of mergedPairs) {
        const ok = await onMergeResources(pair);
        if (!ok) {
          allOk = false;
        }
      }
      if (standaloneIds.length > 0) {
        const ok = await onSendResources(standaloneIds);
        if (!ok) {
          allOk = false;
        }
      }
      if (allOk) {
        setSelection(null);
      }
    } finally {
      setIsSendingSelected(false);
    }
  }

  async function mergeSelected() {
    if (!canMerge) {
      return;
    }
    setIsSendingSelected(true);
    try {
      const ok = await onMergeResources(selectedResources.map((resource) => resource.id));
      if (ok) {
        setSelection(null);
      }
    } finally {
      setIsSendingSelected(false);
    }
  }

  function renderCard(resource: PopupResource) {
    const pairedAudio = resource.pairedAudioId ? resourceById.get(resource.pairedAudioId) : undefined;
    const subtitleHint = view.disambiguatorById.get(resource.id)
      || (scope === "other" ? domainFromUrl(resource.pageUrl) : undefined);

    return (
      <ResourceCard
        key={resource.id}
        busy={isResourceBusy(resource.id) || Boolean(pairedAudio && isResourceBusy(pairedAudio.id))}
        connected={connected}
        isAbsorbedAudio={kind === "audio" && view.absorbedAudioIds.has(resource.id)}
        isExpanded={expandedId === resource.id}
        isProbing={probingIds.has(resource.id)}
        pairedAudio={pairedAudio}
        resource={resource}
        selection={cardSelectionOf(resource, pairedAudio, selection)}
        subtitleHint={subtitleHint}
        thumbnailUrl={resource.thumbnailId ? thumbnails[resource.thumbnailId] : undefined}
        onCopyUrl={copyUrl}
        onMerge={onMergeResources}
        onRemove={removeResource}
        onSelectedChange={updateSelection}
        onSend={onSendResource}
        onToggleExpand={toggleExpand}
      />
    );
  }

  const showKindChips = view.kindCounts.length > 2;
  const directionTooltip = SORT_DIRECTION_LABELS[sort.direction];
  const multiSelectLabel = chrome.i18n.getMessage(isMultiSelect ? "exitMultiSelect" : "multiSelect");

  function renderScrollContent() {
    if (scopedResources.length === 0) {
      return (
        <EmptyState
          icon={scope === "current" ? <TabDesktopRegular /> : <WindowMultipleRegular />}
          title={emptyState.title}
          description={emptyState.description}
        />
      );
    }
    if (isViewEmpty) {
      return (
        <EmptyState
          icon={<FilterDismissRegular />}
          title={chrome.i18n.getMessage("noMatchingResourcesTitle")}
          description={chrome.i18n.getMessage("noMatchingResourcesDescription")}
          action={hasFilters ? (
            <Button appearance="subtle" size="small" onClick={clearFilters}>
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

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.commandBar}>
          <TabList
            appearance="subtle"
            className={styles.scopeTabs}
            selectedValue={scope}
            size="small"
            onTabSelect={(_event, data: SelectTabData) => {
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
            onCheckedValueChange={(_event, data) =>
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
                  disabled={sentScopedIds.length === 0}
                  icon={<DeleteRegular />}
                  secondaryContent={String(sentScopedIds.length)}
                  onClick={() => void onRemoveResources(sentScopedIds)}
                >
                  {chrome.i18n.getMessage("clearSentResources")}
                </MenuItem>
                <MenuItem
                  disabled={scopedResources.length === 0}
                  icon={<DeleteRegular />}
                  secondaryContent={String(scopedResources.length)}
                  onClick={() => void onRemoveResources(scopedResources.map((resource) => resource.id))}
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
              onChange={(_event, data) => setSearchText(data.value)}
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

      {showKindChips && (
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
          <span className={styles.selectionSummary}>
            {chrome.i18n.getMessage("selectedSummary", [String(selectedResources.length)])}
            {hiddenSelectedCount > 0 && (
              <span className={styles.hiddenCountHint}>
                {chrome.i18n.getMessage("hiddenSelectedCount", [String(hiddenSelectedCount)])}
              </span>
            )}
          </span>
          <Tooltip content={mergeTooltip} relationship="label">
            <Button
              appearance="subtle"
              disabledFocusable={!canMerge}
              icon={<MergeRegular />}
              size="small"
              onClick={() => void mergeSelected()}
            >
              {chrome.i18n.getMessage("merge")}
            </Button>
          </Tooltip>
          <Button
            appearance="primary"
            disabled={!canSendSelected}
            icon={<ArrowDownloadRegular />}
            size="small"
            onClick={() => void sendSelected()}
          >
            {`${chrome.i18n.getMessage("download")} (${sendableSelectedCount})`}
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
