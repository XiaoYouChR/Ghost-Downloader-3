/*
 * Ghost Downloader — "download this media" overlay (ISOLATED world).
 * A floating button that locates the active <video> and asks the page-media attribution
 * engine (window.__gdPageMedia) to resolve the right stream, then hands it to the background.
 * Built as a standalone IIFE bundle (see scripts/build.mjs).
 */
import {mediaAtPoint, mediaRect} from "./active-media";
import type {VideoSessionState} from "../types";
import {MEDIA_BUTTON_STYLE_KEY, type MediaButtonStyle} from "../../shared/types";

declare global {
  interface Window {
    GhostDownloaderMediaButton?: { isInstalled: boolean };
  }
}

const IDLE_TIMEOUT_MS = 3000;
const FADE_DURATION_MS = 300;
const SENT_RESET_MS = 1600;
const ERROR_EXPAND_MS = 3000;
const TOOLTIP_DELAY_MS = 500;
const DRAG_THRESHOLD_PX = 5;
const EDGE_GAP_PX = 8;

type Phase = "idle" | "busy" | "sent" | "failed";

interface Placement {
  anchorX: "left" | "right";
  anchorY: "top" | "bottom";
  offsetX: number;
  offsetY: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  width: number;
  height: number;
  hasMoved: boolean;
}

function buildPlacement(button: DOMRect, video: DOMRect): Placement {
  const centerX = button.left + button.width / 2;
  const centerY = button.top + button.height / 2;
  const anchorX = centerX - video.left <= video.right - centerX ? "left" : "right";
  const anchorY = centerY - video.top <= video.bottom - centerY ? "top" : "bottom";
  return {
    anchorX,
    anchorY,
    offsetX: Math.round(anchorX === "left" ? button.left - video.left : button.right - video.right),
    offsetY: Math.round(anchorY === "top" ? button.top - video.top : button.bottom - video.bottom),
  };
}

function buildPosition(video: DOMRect, width: number, height: number, placement: Placement | null): [number, number] {
  if (placement) {
    const left = placement.anchorX === "left"
      ? video.left + placement.offsetX
      : video.right + placement.offsetX - width;
    const top = placement.anchorY === "top"
      ? video.top + placement.offsetY
      : video.bottom + placement.offsetY - height;
    return [left, top];
  }
  let left = video.right - width;
  let top = video.top - height - EDGE_GAP_PX;
  if (top < EDGE_GAP_PX) {
    top = video.bottom + EDGE_GAP_PX;
  }
  if (top + height > innerHeight - EDGE_GAP_PX) {
    left = video.right + EDGE_GAP_PX;
    top = video.top;
    if (left + width > innerWidth - EDGE_GAP_PX) {
      left = video.left - width - EDGE_GAP_PX;
    }
  }
  return [left, top];
}

const PHASE_ICONS: Record<Phase, string> = {
  idle: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M15.5 17a.5.5 0 0 1 .09 1H4.5a.5.5 0 0 1-.09-1H15.5M10 2a.5.5 0 0 1 .5.41V14.3l3.64-3.65a.5.5 0 0 1 .64-.06l.07.06c.17.17.2.44.06.63l-.06.07-4.5 4.5a.5.5 0 0 1-.25.14L10 16a.5.5 0 0 1-.4-.2l-4.46-4.45a.5.5 0 0 1 .64-.76l.07.06 3.65 3.64V2.5c0-.27.22-.5.5-.5"/></svg>`,
  busy: `<svg class="spinner" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="30 18"/></svg>`,
  sent: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M10 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16m0 1a7 7 0 1 0 0 14 7 7 0 0 0 0-14m3.36 4.65c.17.17.2.44.06.63l-.06.07-4 4a.5.5 0 0 1-.64.07l-.07-.06-2-2a.5.5 0 0 1 .63-.77l.07.06L9 11.3l3.65-3.65c.2-.2.51-.2.7 0"/></svg>`,
  failed: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M7.37 3.56a3 3 0 0 1 5.26 0l5.5 10A3 3 0 0 1 15.5 18h-11a3 3 0 0 1-2.63-4.44zm4.38.48a2 2 0 0 0-3.5 0l-5.5 10A2 2 0 0 0 4.5 17h11a2 2 0 0 0 1.75-2.96zM10 12.75a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5m0-6.25c.28 0 .5.22.5.5v4a.5.5 0 0 1-1 0V7c0-.28.22-.5.5-.5"/></svg>`,
};

const DISMISS_ICON = `<svg viewBox="0 0 12 12" aria-hidden="true"><path fill="currentColor" d="m2.09 2.22.06-.07a.5.5 0 0 1 .63-.06l.07.06L6 5.29l3.15-3.14a.5.5 0 1 1 .7.7L6.71 6l3.14 3.15c.18.17.2.44.06.63l-.06.07a.5.5 0 0 1-.63.06l-.07-.06L6 6.71 2.85 9.85a.5.5 0 0 1-.7-.7L5.29 6 2.15 2.85a.5.5 0 0 1-.06-.63l.06-.07z"/></svg>`;

function install(): void {
  if (window.GhostDownloaderMediaButton?.isInstalled) { return; }
  if (!globalThis.chrome?.runtime?.sendMessage) { return; }

  const host = document.createElement("gd-media-button");
  const root = host.attachShadow({ mode: "open" });
  const placementKey = `mediaButtonPlacement:${location.hostname}`;
  let overlayAbort: AbortController | null = null;
  let phaseTimer = 0;
  let tooltipTimer = 0;
  let idleTimer = 0;
  let positionFrame = 0;
  let mouseFrame = 0;
  let lastMouseX = -1;
  let lastMouseY = -1;
  let isVisible = false;
  let isDismissed = false;
  let boundMedia: HTMLVideoElement | null = null;
  let placement: Placement | null = null;
  let drag: DragState | null = null;
  let shouldSkipClick = false;
  let style: MediaButtonStyle = "standard";
  let phase: Phase = "idle";
  let phaseText = "";
  let isErrorExpanded = false;

  Object.assign(host.style, {
    display: "none",
    left: "0",
    opacity: "0",
    position: "fixed",
    top: "0",
    transition: `opacity ${FADE_DURATION_MS}ms ease`,
    zIndex: "2147483647",
  });

  root.innerHTML = `
        <style>
            .wrapper {
                all: initial;
                position: relative;
                display: flex;
                align-items: stretch;
                border-radius: 4px;
                box-shadow: 0 8px 20px rgba(0, 0, 0, 0.18), 0 1px 4px rgba(0, 0, 0, 0.12);
                color: #242424;
                font-family: "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", Roboto, "Helvetica Neue", sans-serif;
                font-size: 14px;
                font-weight: 400;
                line-height: 20px;
                -webkit-font-smoothing: antialiased;
            }
            button {
                all: unset;
                box-sizing: border-box;
                align-items: center;
                background: rgba(255, 255, 255, 0.96);
                border: 1px solid #d1d1d1;
                color: inherit;
                cursor: pointer;
                display: flex;
            }
            button:hover {
                background: #f5f5f5;
            }
            button:active {
                background: #e0e0e0;
            }
            button:focus-visible {
                outline: 2px solid #000000;
                outline-offset: -2px;
            }
            svg {
                display: block;
                flex: none;
            }
            .main {
                border-right: none;
                border-radius: 4px 0 0 4px;
                font-weight: 600;
                gap: 6px;
                height: 32px;
                padding: 0 12px;
                touch-action: none;
                user-select: none;
                white-space: nowrap;
            }
            [data-dragging] .main,
            [data-dragging] .main:hover,
            [data-dragging] .main:active {
                background: #e0e0e0;
                cursor: grabbing;
            }
            .main:disabled {
                cursor: default;
            }
            .icon svg {
                width: 20px;
                height: 20px;
            }
            .status:empty {
                display: none;
            }
            [data-phase="sent"] .status,
            [data-phase="sent"] .icon {
                color: #0e700e;
            }
            [data-phase="failed"] .status,
            [data-phase="failed"] .icon {
                color: #b10e1c;
            }
            [data-phase="busy"] .icon {
                color: #0f6cbd;
            }
            .spinner {
                animation: spin 1s linear infinite;
            }
            @keyframes spin {
                to { transform: rotate(360deg); }
            }
            .close {
                border-left: none;
                border-radius: 0 4px 4px 0;
                color: #616161;
                justify-content: center;
                padding: 0 8px;
            }
            .close:hover {
                color: #242424;
            }
            .close svg {
                width: 12px;
                height: 12px;
            }
            [data-style="standard"] .icon {
                color: inherit;
            }
            [data-style="compact"] .label,
            [data-style="compact"]:not(.expanded) .status {
                display: none;
            }
            [data-style="compact"] .main {
                border-right: 1px solid #d1d1d1;
                border-radius: 4px;
                padding: 0 5px;
            }
            [data-style="compact"].expanded .main {
                padding-right: 12px;
            }
            [data-style="compact"] .close {
                display: none;
                position: absolute;
                top: -6px;
                right: -6px;
                width: 16px;
                height: 16px;
                padding: 0;
                border: 1px solid #d1d1d1;
                border-radius: 50%;
                box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
            }
            [data-style="compact"] .close svg {
                width: 8px;
                height: 8px;
            }
            [data-style="compact"]:hover:not([data-dragging]) .close {
                display: flex;
            }
            .tooltip {
                position: absolute;
                top: calc(100% + 4px);
                right: 0;
                box-sizing: border-box;
                width: max-content;
                max-width: 240px;
                padding: 4px 11px 6px;
                border-radius: 4px;
                background: #ffffff;
                box-shadow: 0 0 2px rgba(0, 0, 0, 0.12), 0 8px 16px rgba(0, 0, 0, 0.14);
                color: #242424;
                font-size: 12px;
                font-weight: 400;
                line-height: 16px;
                pointer-events: none;
                white-space: normal;
                overflow-wrap: anywhere;
            }
            .tooltip.above {
                top: auto;
                bottom: calc(100% + 4px);
            }
            .tooltip.align-left {
                left: 0;
                right: auto;
            }
            .tooltip[hidden] {
                display: none;
            }
        </style>
        <div class="wrapper">
            <button type="button" class="main" aria-label="${chrome.i18n.getMessage("downloadThisMedia")}">
                <span class="icon"></span>
                <span class="label"></span>
                <span class="status"></span>
            </button><button type="button" class="close" aria-label="${chrome.i18n.getMessage("cancel")}">${DISMISS_ICON}</button>
            <div class="tooltip" role="tooltip" hidden></div>
        </div>
    `;

  const wrapper = root.querySelector<HTMLElement>(".wrapper")!;
  const button = root.querySelector<HTMLButtonElement>(".main")!;
  const icon = root.querySelector(".icon")!;
  const label = root.querySelector(".label")!;
  const status = root.querySelector(".status")!;
  const closeButton = root.querySelector<HTMLButtonElement>(".close")!;
  const tooltip = root.querySelector<HTMLElement>(".tooltip")!;
  let tooltipTarget: HTMLButtonElement | null = null;

  function tooltipText(): string {
    if (tooltipTarget === closeButton) { return chrome.i18n.getMessage("cancel"); }
    if (style === "compact" && phase !== "idle") { return phaseText; }
    return chrome.i18n.getMessage("sendCurrentMediaToGhostDownloader");
  }

  function render(): void {
    wrapper.dataset.style = style;
    wrapper.dataset.phase = phase;
    wrapper.classList.toggle("expanded", isErrorExpanded);
    button.disabled = phase === "busy";
    icon.innerHTML = style === "compact" ? PHASE_ICONS[phase] : PHASE_ICONS.idle;
    label.textContent = phase === "busy" ? phaseText : chrome.i18n.getMessage("downloadThisMedia");
    status.textContent = phase === "sent" || phase === "failed" ? phaseText : "";
    tooltip.textContent = tooltipText();
    scheduleRefresh();
  }

  function setPhase(next: Phase, text = ""): void {
    phase = next;
    phaseText = text;
    clearTimeout(phaseTimer);
    isErrorExpanded = next === "failed";
    if (next === "sent") {
      phaseTimer = window.setTimeout(() => setPhase("idle"), SENT_RESET_MS);
    } else if (next === "failed") {
      phaseTimer = window.setTimeout(() => {
        isErrorExpanded = false;
        render();
      }, ERROR_EXPAND_MS);
    }
    render();
  }

  function showTooltip(): void {
    tooltip.textContent = tooltipText();
    tooltip.hidden = false;
    const box = host.getBoundingClientRect();
    tooltip.classList.toggle("above", box.bottom + 4 + tooltip.offsetHeight > innerHeight - EDGE_GAP_PX);
    tooltip.classList.toggle("align-left", box.right - tooltip.offsetWidth < EDGE_GAP_PX);
  }

  function hideTooltip(): void {
    clearTimeout(tooltipTimer);
    tooltipTarget = null;
    tooltip.hidden = true;
  }

  for (const target of [button, closeButton]) {
    target.addEventListener("mouseenter", () => {
      if (drag) { return; }
      hideTooltip();
      tooltipTarget = target;
      tooltipTimer = window.setTimeout(showTooltip, TOOLTIP_DELAY_MS);
    });
    target.addEventListener("mouseleave", hideTooltip);
  }

  const mediaResizeObserver = new ResizeObserver(scheduleRefresh);

  function bindMedia(next: HTMLVideoElement | null): void {
    if (next === boundMedia) { return; }
    if (boundMedia) { mediaResizeObserver.unobserve(boundMedia); }
    boundMedia = next;
    if (boundMedia) { mediaResizeObserver.observe(boundMedia); }
  }

  function setPosition(left: number, top: number, width: number, height: number): void {
    const x = Math.round(Math.max(EDGE_GAP_PX, Math.min(left, innerWidth - width - EDGE_GAP_PX)));
    const y = Math.round(Math.max(EDGE_GAP_PX, Math.min(top, innerHeight - height - EDGE_GAP_PX)));
    host.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  function showButton(): void {
    if (isVisible || isDismissed) { return; }
    if (!host.isConnected) { (document.documentElement || document.body)?.appendChild(host); }
    isVisible = true;
    host.style.display = "block";
    host.style.pointerEvents = "auto";
    refreshPosition();
    void host.offsetHeight;
    host.style.opacity = "1";
  }

  function hideButton(): void {
    if (!isVisible) { return; }
    isVisible = false;
    bindMedia(null);
    hideTooltip();
    host.style.pointerEvents = "none";
    host.style.opacity = "0";
  }

  function resetIdleTimer(): void {
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      if (!drag && !host.matches(":hover")) { hideButton(); }
    }, IDLE_TIMEOUT_MS);
  }

  host.addEventListener("transitionend", () => {
    if (host.style.opacity === "0") {
      host.style.display = "none";
    }
  });

  host.addEventListener("mouseenter", () => clearTimeout(idleTimer));
  host.addEventListener("mouseleave", () => {
    if (!drag) { resetIdleTimer(); }
  });

  function onMouseMove(event: MouseEvent): void {
    if (isDismissed || drag) { return; }
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
    if (!mouseFrame) {
      mouseFrame = requestAnimationFrame(onMouseMoveFrame);
    }
  }

  function onMouseMoveFrame(): void {
    mouseFrame = 0;
    if (isDismissed || drag || host.matches(":hover")) { return; }
    const hit = mediaAtPoint(lastMouseX, lastMouseY);
    if (!hit) { return; }
    bindMedia(hit);
    if (!isVisible) {
      showButton();
    } else {
      scheduleRefresh();
    }
    resetIdleTimer();
  }

  function scheduleRefresh(): void {
    if (!isVisible || drag || positionFrame) { return; }
    positionFrame = requestAnimationFrame(refreshPosition);
  }

  function refreshPosition(): void {
    positionFrame = 0;
    if (!isVisible || drag) { return; }
    const rect = boundMedia ? mediaRect(boundMedia) : null;
    if (!rect) {
      hideButton();
      return;
    }
    const width = host.offsetWidth;
    const height = host.offsetHeight;
    const [left, top] = buildPosition(rect, width, height, placement);
    setPosition(left, top, width, height);
  }

  function enableOverlay(): void {
    isDismissed = false;
    if (!host.isConnected) {
      document.documentElement.appendChild(host);
    }
    if (overlayAbort) { return; }
    overlayAbort = new AbortController();
    const { signal } = overlayAbort;
    document.addEventListener("mousemove", onMouseMove, { passive: true, signal });
    addEventListener("resize", scheduleRefresh, { passive: true, signal });
    addEventListener("scroll", scheduleRefresh, { passive: true, capture: true, signal });
    document.addEventListener("loadedmetadata", scheduleRefresh, { capture: true, signal });
    addEventListener("blur", () => endDrag(), { signal });
  }

  function disableOverlay(): void {
    overlayAbort?.abort();
    overlayAbort = null;
    drag = null;
    delete wrapper.dataset.dragging;
    hideButton();
    host.style.display = "none";
    host.remove();
    clearTimeout(idleTimer);
    cancelAnimationFrame(mouseFrame);
    cancelAnimationFrame(positionFrame);
    mouseFrame = 0;
    positionFrame = 0;
  }

  async function sendMedia(): Promise<void> {
    if (phase === "busy") { return; }
    const media = boundMedia?.isConnected ? boundMedia : null;
    if (!media) {
      setPhase("failed", chrome.i18n.getMessage("errorNoMediaDetected"));
      return;
    }

    const pageMedia = window.__gdPageMedia;
    if (!pageMedia?.selectMediaForElement) {
      setPhase("failed", chrome.i18n.getMessage("errorExtensionNotReady"));
      return;
    }

    setPhase("busy", chrome.i18n.getMessage("resolving"));

    function onState(next: VideoSessionState): void {
      if (next === "waiting") { setPhase("busy", chrome.i18n.getMessage("waitingForResource")); }
      else if (next === "resolving" || next === "dispatched") { setPhase("busy", chrome.i18n.getMessage("sending")); }
    }

    try {
      const resolution = await pageMedia.selectMediaForElement(media, {
        poster: media.poster || "",
        linkUrl: media.closest<HTMLAnchorElement>("a[href]")?.href ?? "",
        // Facebook marks its players with data-video-id, but wraps those in its feed's Reels row
        // in their /reel/<id> links instead.
        videoId: media.closest("[data-video-id]")?.getAttribute("data-video-id")
          ?? /\/reel\/(\d+)(?:[/?]|$)/.exec(media.closest('a[href*="/reel/"]')?.getAttribute("href") ?? "")?.[1]
          ?? "",
      }, onState);
      if (resolution?.kind !== "selection") {
        const message = resolution?.kind === "refused" ? resolution.message : "";
        setPhase("failed", message || chrome.i18n.getMessage("errorCannotLocateMedia"));
        return;
      }
      const result = await chrome.runtime.sendMessage({
        type: "page_download_media",
        selection: resolution.selection,
        href: location.href,
        title: document.title,
        mediaLabel: resolution.mediaLabel,
      });
      const isSent = Boolean(result?.ok);
      if (isSent) {
        setPhase("sent", chrome.i18n.getMessage("sent"));
      } else {
        setPhase("failed", result?.message || chrome.i18n.getMessage("errorSendFailed"));
      }
      pageMedia.markDispatchResult?.(media, isSent, result?.message || "");
    } catch (error) {
      const message = error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed");
      setPhase("failed", message);
      pageMedia.markDispatchResult?.(media, false, message);
    }
  }

  closeButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    isDismissed = true;
    hideButton();
  });

  function endDrag(event?: PointerEvent): void {
    if (!drag || (event && event.pointerId !== drag.pointerId)) { return; }
    const { hasMoved, pointerId } = drag;
    drag = null;
    delete wrapper.dataset.dragging;
    if (button.hasPointerCapture(pointerId)) {
      button.releasePointerCapture(pointerId);
    }
    if (hasMoved) {
      shouldSkipClick = true;
      window.setTimeout(() => { shouldSkipClick = false; }, 0);
      const rect = boundMedia ? mediaRect(boundMedia) : null;
      if (rect) {
        placement = buildPlacement(host.getBoundingClientRect(), rect);
        void chrome.storage.local.set({ [placementKey]: placement });
      } else {
        hideButton();
      }
    }
    if (!host.matches(":hover")) {
      resetIdleTimer();
    }
  }

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) { return; }
    event.preventDefault();
    hideTooltip();
    clearTimeout(idleTimer);
    const box = host.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: box.left,
      startTop: box.top,
      width: box.width,
      height: box.height,
      hasMoved: false,
    };
    shouldSkipClick = false;
    button.setPointerCapture(event.pointerId);
  });

  button.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) { return; }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.hasMoved) {
      if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) { return; }
      drag.hasMoved = true;
      wrapper.dataset.dragging = "";
    }
    setPosition(drag.startLeft + dx, drag.startTop + dy, drag.width, drag.height);
  });

  button.addEventListener("pointerup", endDrag);
  button.addEventListener("lostpointercapture", endDrag);

  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (shouldSkipClick) { shouldSkipClick = false; return; }
    void sendMedia();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "media_button_set_enabled") { return; }
    if (message.enabled) {
      enableOverlay();
    } else {
      disableOverlay();
    }
    sendResponse({ ok: true });
  });

  void chrome.runtime.sendMessage({ type: "page_media_button_state" }).then(
    (result) => {
      if (result?.enabled !== false) {
        enableOverlay();
      }
    },
    enableOverlay,
  );

  void chrome.storage.local
    .get({ [MEDIA_BUTTON_STYLE_KEY]: "standard", [placementKey]: null })
    .then((result) => {
      style = result[MEDIA_BUTTON_STYLE_KEY] as MediaButtonStyle;
      placement = result[placementKey] as Placement | null;
      render();
    });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") { return; }
    if (changes[MEDIA_BUTTON_STYLE_KEY]) {
      style = (changes[MEDIA_BUTTON_STYLE_KEY].newValue ?? "standard") as MediaButtonStyle;
      render();
    }
    if (changes[placementKey]) {
      placement = (changes[placementKey].newValue ?? null) as Placement | null;
      scheduleRefresh();
    }
  });

  render();

  window.GhostDownloaderMediaButton = {
    isInstalled: true,
  };
}

install();
