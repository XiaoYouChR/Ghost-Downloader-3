const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

export function toReadableSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  let size = bytes;
  let index = 0;
  while (size >= 1024 && index < SIZE_UNITS.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 100 || index === 0 ? 0 : 1)} ${SIZE_UNITS[index]}`;
}

export function toReadableDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "00:00";
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return hours > 0 ? `${String(hours).padStart(2, "0")}:${mmss}` : mmss;
}

export function toResolutionLabel(width?: number, height?: number): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return "";
  }
  const shortEdge = Math.min(width, height);
  if (shortEdge >= 4320) {
    return "8K";
  }
  if (shortEdge >= 2160) {
    return "4K";
  }
  return `${shortEdge}p`;
}

export function toReadableBitrate(bandwidth?: number): string {
  if (!bandwidth || bandwidth <= 0) {
    return "";
  }
  if (bandwidth >= 1_000_000) {
    return `${(bandwidth / 1_000_000).toFixed(1)} Mbps`;
  }
  return `${Math.round(bandwidth / 1000)} kbps`;
}
