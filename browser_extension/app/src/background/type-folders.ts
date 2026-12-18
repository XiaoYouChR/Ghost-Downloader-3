import {kindFromMimeAndExt} from "../models/resource";
import {toFileExtension, toUrlFilename} from "../shared/url";
import {DOWNLOAD_FOLDER_KEY, SHOULD_SORT_BY_TYPE_KEY, TYPE_FOLDERS_KEY} from "./constants";
import type {CreateTaskRequest} from "./desktop-bridge";

// Sorting by type sends each task with its type's folder as `path`; the desktop saves there,
// creating the folder, instead of in its own download folder.
export type FolderCategory = "video" | "music" | "pictures" | "pdf" | "documents" | "compressed" | "programs" | "other";

export const FOLDER_CATEGORIES: ReadonlyArray<FolderCategory> = [
  "video", "music", "pictures", "pdf", "documents", "compressed", "programs", "other",
];

export const DEFAULT_TYPE_FOLDERS: Readonly<Record<FolderCategory, string>> = {
  video: "Video",
  music: "Music",
  pictures: "Pictures",
  pdf: "PDF",
  documents: "Documents",
  compressed: "Compressed",
  programs: "Programs",
  other: "Other",
};

const PROGRAM_EXTENSIONS = new Set(["exe", "msi", "msix", "appx", "apk", "xapk", "dmg", "pkg", "deb", "rpm", "appimage"]);

// Page media and merges end up as video files; anything else goes by its file name.
export function folderCategoryOf(source: string, filename: string): FolderCategory {
  if (source === "page_media" || source === "resource_merge") { return "video"; }
  const extension = toFileExtension(filename);
  if (extension === "m3u8" || extension === "mpd") { return "video"; }
  switch (kindFromMimeAndExt("", extension)) {
    case "video":
      return "video";
    case "audio":
      return "music";
    case "image":
      return "pictures";
    case "pdf":
      return "pdf";
    case "document":
    case "spreadsheet":
      return "documents";
    case "archive":
      return "compressed";
    default:
      return PROGRAM_EXTENSIONS.has(extension) ? "programs" : "other";
  }
}

// A full path stands alone; a name is a folder inside the main one. "" leaves the task to the
// desktop's own download folder.
export function buildFolderPath(mainFolder: string, folder: string): string {
  const name = folder.trim();
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(name)) { return name; }
  const main = mainFolder.trim().replace(/[\\/]+$/, "");
  if (!main || !name) { return main; }
  return `${main}${main.includes("\\") ? "\\" : "/"}${name}`;
}

// With sorting by type on, a new task carries its type's folder, unless it already names one.
export async function withTypeFolder<T extends { type: string }>(request: T): Promise<T> {
  if (request.type !== "create_task") { return request; }
  const task = request as unknown as CreateTaskRequest;
  if (task.payload.path) { return request; }
  const settings = await chrome.storage.local.get({
    [SHOULD_SORT_BY_TYPE_KEY]: false,
    [DOWNLOAD_FOLDER_KEY]: "",
    [TYPE_FOLDERS_KEY]: DEFAULT_TYPE_FOLDERS,
  });
  if (!settings[SHOULD_SORT_BY_TYPE_KEY]) { return request; }
  const filename = String(task.payload.filename || "") || toUrlFilename(String(task.payload.url || ""));
  const folders = { ...DEFAULT_TYPE_FOLDERS, ...(settings[TYPE_FOLDERS_KEY] as Partial<Record<FolderCategory, string>>) };
  const path = buildFolderPath(String(settings[DOWNLOAD_FOLDER_KEY]), folders[folderCategoryOf(task.source, filename)]);
  return path ? { ...request, payload: { ...task.payload, path } } : request;
}
