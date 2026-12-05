import type {TaskSummary} from "../shared/types";

let baseIcon16: ImageBitmap | null = null;
let baseIcon32: ImageBitmap | null = null;
let canvas16: OffscreenCanvas | null = null;
let canvas32: OffscreenCanvas | null = null;
let indeterminateAngle = 0;
let indeterminateTimer: number | null = null;
let isShowingProgress = false;
let lastProgressBucket = -1;

const BRAND_COLOR = "#0078d4";
const TRACK_COLOR = "rgba(0, 0, 0, 0.12)";
const ARC_LENGTH = Math.PI / 2;
const FRAME_INTERVAL_MS = 180;
const ANGLE_STEP = Math.PI / 12;

export async function loadBaseIcons(): Promise<void> {
  if (!chrome.action?.setIcon) {
    return;
  }
  try {
    const response = await fetch(chrome.runtime.getURL("icon48.png"));
    const blob = await response.blob();
    baseIcon16 = await createImageBitmap(blob, { resizeWidth: 16, resizeHeight: 16 });
    baseIcon32 = await createImageBitmap(blob, { resizeWidth: 32, resizeHeight: 32 });
  } catch {
    // Icon load failure is non-fatal — progress ring just won't render.
  }
}

function drawIcon(size: 16 | 32, icon: ImageBitmap, arc: { start: number; end: number }): ImageData {
  let canvas = size === 16 ? canvas16 : canvas32;
  if (!canvas) {
    canvas = new OffscreenCanvas(size, size);
    if (size === 16) {
      canvas16 = canvas;
    } else {
      canvas32 = canvas;
    }
  }
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(icon, 0, 0, size, size);

  const lineWidth = size >= 32 ? 2 : 1.5;
  const center = size / 2;
  const radius = center - lineWidth / 2 - 0.5;

  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.arc(center, center, radius, 0, Math.PI * 2);
  ctx.strokeStyle = TRACK_COLOR;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(center, center, radius, arc.start, arc.end);
  ctx.strokeStyle = BRAND_COLOR;
  ctx.stroke();

  return ctx.getImageData(0, 0, size, size);
}

function pushIcon(arc: { start: number; end: number }): void {
  if (!baseIcon16 || !baseIcon32 || !chrome.action?.setIcon) {
    return;
  }
  chrome.action.setIcon({
    imageData: {
      16: drawIcon(16, baseIcon16, arc),
      32: drawIcon(32, baseIcon32, arc),
    },
  });
}

function resetIcon(): void {
  if (!isShowingProgress) {
    return;
  }
  stopIndeterminate();
  isShowingProgress = false;
  lastProgressBucket = -1;
  chrome.action?.setIcon?.({
    path: { 16: "icon16.png", 32: "icon32.png", 48: "icon48.png", 128: "icon128.png" },
  });
}

function startIndeterminate(): void {
  if (indeterminateTimer !== null) {
    return;
  }
  indeterminateTimer = self.setInterval(() => {
    indeterminateAngle = (indeterminateAngle + ANGLE_STEP) % (Math.PI * 2);
    pushIcon({ start: indeterminateAngle, end: indeterminateAngle + ARC_LENGTH });
  }, FRAME_INTERVAL_MS);
}

function stopIndeterminate(): void {
  if (indeterminateTimer !== null) {
    self.clearInterval(indeterminateTimer);
    indeterminateTimer = null;
  }
  indeterminateAngle = 0;
}

export function updateIconForTasks(tasks: TaskSummary[]): void {
  const running = tasks.filter((t) => t.status === "running");
  if (running.length === 0) {
    resetIcon();
    return;
  }

  isShowingProgress = true;

  let knownTotal = 0;
  let knownReceived = 0;
  for (const t of running) {
    if (t.fileSize > 0) {
      knownTotal += t.fileSize;
      knownReceived += t.receivedBytes;
    }
  }

  if (knownTotal > 0) {
    stopIndeterminate();
    const progress = Math.min(knownReceived / knownTotal, 1);
    const bucket = Math.round(progress * 64);
    if (bucket === lastProgressBucket) {
      return;
    }
    lastProgressBucket = bucket;
    const startAngle = -Math.PI / 2;
    pushIcon({ start: startAngle, end: startAngle + (bucket / 64) * Math.PI * 2 });
  } else {
    lastProgressBucket = -1;
    startIndeterminate();
  }
}
