import type {PopupResource, ResourceKind, ResourceSort, ResourceSortField} from "../shared/types";
import {
  domainFromUrl,
  filenameFromUrl,
  isDashSegment,
  isManifestResource,
  kindOf,
} from "../shared/utils";

interface ResourceQuery {
  kind: ResourceKind | "all";
  text: string;
  sort: ResourceSort;
}

interface ResourceView {
  primaryCount: number;
  kindCounts: Array<{ kind: ResourceKind | "all"; count: number }>;
  resources: PopupResource[];
  streamParts: PopupResource[];
  disambiguatorById: ReadonlyMap<string, string>;
  absorbedAudioIds: ReadonlySet<string>;
}

const KIND_ORDER: ResourceKind[] = ["video", "audio", "pdf", "image", "archive", "document", "spreadsheet", "other"];
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function rawFilenameOf(resource: PopupResource): string {
  return resource.filename || filenameFromUrl(resource.url);
}

export function displayTitleOf(resource: PopupResource): string {
  if (resource.mediaLabel) {
    return resource.mediaLabel;
  }
  if ((isDashSegment(resource) || isManifestResource(resource)) && resource.pageTitle) {
    return resource.pageTitle;
  }
  return resource.filename || resource.pageTitle || filenameFromUrl(resource.url) || resource.url;
}

function byNewest(left: PopupResource, right: PopupResource): number {
  return right.capturedAt - left.capturedAt;
}

function resolutionScore(resource: PopupResource): number {
  const width = resource.videoWidth ?? 0;
  const height = resource.videoHeight ?? 0;
  if (width > 0 && height > 0) {
    return Math.min(width, height) * 100_000 + Math.max(width, height);
  }
  return 0;
}

function durationScore(resource: PopupResource): number {
  if (resource.isLive || !resource.duration || resource.duration <= 0) {
    return 0;
  }
  return resource.duration;
}

function unknownSortRank(resource: PopupResource, field: ResourceSortField): number {
  switch (field) {
    case "resolution":
      return resolutionScore(resource) > 0 ? 0 : 1;
    case "duration":
      return durationScore(resource) > 0 ? 0 : 1;
    case "size":
      return resource.size > 0 ? 0 : 1;
    default:
      return 0;
  }
}

const ASCENDING: Record<ResourceSortField, (left: PopupResource, right: PopupResource) => number> = {
  time: (left, right) => left.capturedAt - right.capturedAt,
  resolution: (left, right) => resolutionScore(left) - resolutionScore(right),
  duration: (left, right) => durationScore(left) - durationScore(right),
  size: (left, right) => left.size - right.size,
  name: (left, right) => NAME_COLLATOR.compare(displayTitleOf(left), displayTitleOf(right)),
};

function matchWords(resource: PopupResource, words: string[]): boolean {
  if (words.length === 0) {
    return true;
  }
  const text = `${resource.mediaLabel ?? ""} ${rawFilenameOf(resource)} ${resource.url} ${resource.pageTitle}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

function hasDistinctValues(values: string[]): boolean {
  const nonEmpty = new Set(values.filter(Boolean));
  return nonEmpty.size >= 2;
}

function addDisambiguators(items: PopupResource[], map: Map<string, string>): void {
  const groups = new Map<string, PopupResource[]>();
  for (const resource of items) {
    const title = displayTitleOf(resource);
    const list = groups.get(title);
    if (list) {
      list.push(resource);
    } else {
      groups.set(title, [resource]);
    }
  }

  for (const [title, group] of groups) {
    if (group.length < 2) {
      continue;
    }

    const filenames = group.map((resource) => {
      const name = rawFilenameOf(resource);
      return name && name !== title ? name : "";
    });
    if (hasDistinctValues(filenames)) {
      group.forEach((resource, index) => {
        if (filenames[index]) {
          map.set(resource.id, filenames[index]);
        }
      });
      continue;
    }

    const hosts = group.map((resource) => domainFromUrl(resource.url));
    if (hasDistinctValues(hosts)) {
      group.forEach((resource, index) => {
        if (hosts[index]) {
          map.set(resource.id, hosts[index]);
        }
      });
    }
  }
}

function absorbedAudioIdsOf(items: PopupResource[]): ReadonlySet<string> {
  const itemIds = new Set(items.map((resource) => resource.id));
  const absorbed = new Set<string>();
  for (const resource of items) {
    if (resource.pairedAudioId && itemIds.has(resource.pairedAudioId)) {
      absorbed.add(resource.pairedAudioId);
    }
  }
  return absorbed;
}

export function primaryResourceCount(resources: PopupResource[]): number {
  const primaryAll = resources.filter((resource) => !resource.isStreamPart);
  return primaryAll.length - absorbedAudioIdsOf(primaryAll).size;
}

/** kindCounts counts after the text search; the queried kind stays listed even at 0. */
export function buildResourceView(resources: PopupResource[], query: ResourceQuery): ResourceView {
  const primaryAll: PopupResource[] = [];
  const streamPartsAll: PopupResource[] = [];
  for (const resource of resources) {
    if (resource.isStreamPart) {
      streamPartsAll.push(resource);
    } else {
      primaryAll.push(resource);
    }
  }

  const primaryCount = primaryAll.length - absorbedAudioIdsOf(primaryAll).size;

  const words = query.text.toLowerCase().split(/\s+/).filter(Boolean);
  const matchedResources = primaryAll.filter((resource) => matchWords(resource, words));
  const absorbedAudioIds = absorbedAudioIdsOf(matchedResources);
  const matchedPrimary = matchedResources.map((resource) => ({ resource, kind: kindOf(resource) }));

  let allCount = 0;
  const counts = new Map<ResourceKind, number>();
  for (const { resource, kind } of matchedPrimary) {
    const isAbsorbed = absorbedAudioIds.has(resource.id);
    if (!isAbsorbed) {
      allCount += 1;
    }
    if (kind === "audio" || !isAbsorbed) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }

  const kindCounts: ResourceView["kindCounts"] = [
    { kind: "all", count: allCount },
    ...KIND_ORDER
      .filter((kind) => counts.has(kind) || kind === query.kind)
      .map((kind) => ({ kind, count: counts.get(kind) ?? 0 })),
  ];

  const sign = query.sort.direction === "asc" ? 1 : -1;
  const field = query.sort.field;
  const compare = (left: PopupResource, right: PopupResource) =>
    (unknownSortRank(left, field) - unknownSortRank(right, field))
    || sign * ASCENDING[field](left, right)
    || byNewest(left, right);

  const visibleResources = matchedPrimary
    .filter(({ resource, kind }) => {
      if (query.kind === "audio") {
        return kind === "audio";
      }
      if (absorbedAudioIds.has(resource.id)) {
        return false;
      }
      return query.kind === "all" || kind === query.kind;
    })
    .map(({ resource }) => resource)
    .sort(compare);

  const visibleStreamParts = streamPartsAll
    .filter((resource) => matchWords(resource, words) && (query.kind === "all" || kindOf(resource) === query.kind))
    .sort(compare);

  const disambiguatorById = new Map<string, string>();
  addDisambiguators(visibleResources, disambiguatorById);
  addDisambiguators(visibleStreamParts, disambiguatorById);

  return {
    primaryCount,
    kindCounts,
    resources: visibleResources,
    streamParts: visibleStreamParts,
    disambiguatorById,
    absorbedAudioIds,
  };
}
