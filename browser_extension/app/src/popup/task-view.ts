import {kindFromMimeAndExt} from "../models/resource";
import type {ResourceKind, TaskSort, TaskSortField, TaskSummary} from "../shared/types";
import {toFileExtension} from "../shared/url";

export interface TaskQuery {
  text: string;
  sort: TaskSort;
}

const STATUS_ORDER = ["running", "waiting", "paused", "failed", "completed"];
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function toStatusRank(task: TaskSummary): number {
  if (task.status === "completed" && !task.canOpenFile) {
    return STATUS_ORDER.length;
  }
  return STATUS_ORDER.indexOf(task.status);
}

const ASCENDING: Record<TaskSortField, (left: TaskSummary, right: TaskSummary) => number> = {
  time: (left, right) => left.createdAt - right.createdAt,
  status: (left, right) => toStatusRank(left) - toStatusRank(right),
  name: (left, right) => NAME_COLLATOR.compare(left.name, right.name),
  size: (left, right) => left.fileSize - right.fileSize,
};

export function toTaskIcon(task: TaskSummary): { kind: ResourceKind; isManifest: boolean } {
  // The desktop sends fileExt bare ("mp4"), not as a filename.
  const ext = task.fileExt || toFileExtension(task.name);
  const isManifest = task.packName.includes("m3u8") || ext === "m3u8" || ext === "mpd";
  return {
    kind: isManifest ? "video" : kindFromMimeAndExt("", ext),
    isManifest,
  };
}

/** Unknown sizes stay last and ties fall back to newest first, whichever the direction. */
export function buildTaskView(tasks: TaskSummary[], { text, sort }: TaskQuery): TaskSummary[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const sign = sort.direction === "asc" ? 1 : -1;
  return tasks
    .filter((task) => words.every((word) => task.name.toLowerCase().includes(word)))
    .sort((left, right) =>
      (sort.field === "size" ? Number(left.fileSize <= 0) - Number(right.fileSize <= 0) : 0)
      || sign * ASCENDING[sort.field](left, right)
      || right.createdAt - left.createdAt);
}
