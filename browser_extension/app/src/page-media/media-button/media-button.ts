/*
 * Ghost Downloader — "download this media" overlay (ISOLATED world).
 * A floating button that locates the active <video> and asks the page-media attribution
 * engine (window.__gdPageMedia) to resolve the right stream, then hands it to the background.
 * Built as a standalone IIFE bundle (see scripts/build.mjs).
 */
import {findActiveMedia, type ActiveMedia} from "./active-media";
import type {DownloadOption, DownloadOptionKind, VideoSessionState} from "../types";
import {MEDIA_BUTTON_STYLE_KEY, type MediaButtonStyle} from "../../shared/types";

declare global {
  interface Window {
    GhostDownloaderMediaButton?: { installed: boolean };
  }
}

const IDLE_TIMEOUT_MS = 3000;
const FADE_DURATION_MS = 300;
const SENT_RESET_MS = 1600;
const OPTION_FAILED_RESET_MS = 2500;
const ERROR_EXPAND_MS = 3000;
const TOOLTIP_DELAY_MS = 500;

type Phase = "idle" | "busy" | "sent" | "failed";
type OptionRowState = {
  phase: Phase;
  resetTimer: number;
};
type LockedMedia = {
  media: HTMLVideoElement;
  rect: DOMRect;
  poster: string;
  linkUrl: string;
};

const PHASE_ICONS: Record<Phase, string> = {
  idle: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M15.5 17a.5.5 0 0 1 .09 1H4.5a.5.5 0 0 1-.09-1H15.5M10 2a.5.5 0 0 1 .5.41V14.3l3.64-3.65a.5.5 0 0 1 .64-.06l.07.06c.17.17.2.44.06.63l-.06.07-4.5 4.5a.5.5 0 0 1-.25.14L10 16a.5.5 0 0 1-.4-.2l-4.46-4.45a.5.5 0 0 1 .64-.76l.07.06 3.65 3.64V2.5c0-.27.22-.5.5-.5"/></svg>`,
  busy: `<svg class="spinner" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="30 18"/></svg>`,
  sent: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M10 2a8 8 0 1 1 0 16 8 8 0 0 1 0-16m0 1a7 7 0 1 0 0 14 7 7 0 0 0 0-14m3.36 4.65c.17.17.2.44.06.63l-.06.07-4 4a.5.5 0 0 1-.64.07l-.07-.06-2-2a.5.5 0 0 1 .63-.77l.07.06L9 11.3l3.65-3.65c.2-.2.51-.2.7 0"/></svg>`,
  failed: `<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M7.37 3.56a3 3 0 0 1 5.26 0l5.5 10A3 3 0 0 1 15.5 18h-11a3 3 0 0 1-2.63-4.44zm4.38.48a2 2 0 0 0-3.5 0l-5.5 10A2 2 0 0 0 4.5 17h11a2 2 0 0 0 1.75-2.96zM10 12.75a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5m0-6.25c.28 0 .5.22.5.5v4a.5.5 0 0 1-1 0V7c0-.28.22-.5.5-.5"/></svg>`,
};

const OPTION_KIND_ICONS: Record<DownloadOptionKind, string> = {
  video: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="2.2"/><path d="M8.5 7.6 13 10l-4.5 2.4z"/></svg>`,
  audio: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 14.5V6.2l7-1.4v8.2"/><circle cx="6" cy="14.5" r="2"/><circle cx="13" cy="13" r="2"/></svg>`,
  cover: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="2.2"/><circle cx="7" cy="7.5" r="1.2"/><path d="m3.5 14 4-4 3.2 3.2 2.3-2.2 3.5 3"/></svg>`,
};

const AUDIO_TRACK_ICON = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8h3l3.5-3v10l-3.5-3h-3z"/><path d="M13 7.5a3.5 3.5 0 0 1 0 5"/><path d="M15.2 5.5a6.3 6.3 0 0 1 0 9"/></svg>`;

const OPTION_ACTION_ICONS: Record<Phase, string> = {
  idle: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5V13"/><path d="M6.5 9.5 10 13l3.5-3.5"/><path d="M4 16h12"/></svg>`,
  busy: `<svg class="spinner" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="28 14"/></svg>`,
  sent: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 10.5 3.5 3.5 7.5-8"/></svg>`,
  failed: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 6.5v4.2"/><circle cx="10" cy="13.5" r="0.7" fill="currentColor" stroke="none"/></svg>`,
};

const DISMISS_ICON = `<svg viewBox="0 0 12 12" aria-hidden="true"><path fill="currentColor" d="m2.09 2.22.06-.07a.5.5 0 0 1 .63-.06l.07.06L6 5.29l3.15-3.14a.5.5 0 1 1 .7.7L6.71 6l3.14 3.15c.18.17.2.44.06.63l-.06.07a.5.5 0 0 1-.63.06l-.07-.06L6 6.71 2.85 9.85a.5.5 0 0 1-.7-.7L5.29 6 2.15 2.85a.5.5 0 0 1-.06-.63l.06-.07z"/></svg>`;

(function installGhostDownloaderMediaButton() {
  if (window.GhostDownloaderMediaButton?.installed) { return; }
  if (!globalThis.chrome?.runtime?.sendMessage) { return; }

  const host = document.createElement("gd-media-button");
  const root = host.attachShadow({ mode: "open" });
  let resetTimer = 0;
  let expandTimer = 0;
  let tooltipTimer = 0;
  let updateQueued = false;
  let enabled = false;
  let positionTimer = 0;
  let idleTimer = 0;
  let isVisible = false;
  let isHoveringButton = false;
  let mouseMoveQueued = false;
  let lastMouseX = -1;
  let lastMouseY = -1;
  let dismissedMedia = new WeakSet<HTMLVideoElement>();
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let style: MediaButtonStyle = "standard";
  let phase: Phase = "idle";
  let phaseText = "";
  let isErrorExpanded = false;
  let lockedMedia: LockedMedia | null = null;
  let downloadInFlight = false;
  let isDragging = false;
  let isMenuOpen = false;
  let menuSessionId = 0;
  let menuMedia: HTMLVideoElement | null = null;
  let menuOptions: ReadonlyArray<DownloadOption> = [];
  let focusedOptionIndex = -1;
  const optionStates = new Map<HTMLButtonElement, OptionRowState>();
  const handledMenuKeyEvents = new WeakSet<Event>();
  const DRAG_THRESHOLD = 5;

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
                white-space: nowrap;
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
                z-index: 1;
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
            [data-style="compact"]:hover .close {
                display: flex;
            }
            [data-style="compact"].menu-open .close {
                display: none;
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
            .tooltip[hidden] {
                display: none;
            }
            .menu {
                position: absolute;
                top: calc(100% + 6px);
                right: 0;
                left: auto;
                bottom: auto;
                z-index: 3;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 196px;
                max-width: 248px;
                max-height: 280px;
                overflow-y: auto;
                overscroll-behavior: contain;
                scrollbar-width: thin;
                padding: 6px;
                border-radius: 8px;
                background: #ffffff;
                border: 1px solid #e0e0e0;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14), 0 1px 3px rgba(0, 0, 0, 0.08);
            }
            .menu.above {
                top: auto;
                bottom: calc(100% + 6px);
            }
            .menu.align-left {
                left: 0;
                right: auto;
            }
            .menu[hidden] {
                display: none;
            }
            .option-item {
                width: 100%;
                height: 36px;
                flex: none;
                padding: 0 10px;
                border: none;
                border-radius: 6px;
                background: transparent;
                gap: 8px;
                color: #181818;
                font-size: 13px;
                font-weight: 500;
                line-height: 20px;
                text-align: left;
                transition: background-color 120ms ease, color 120ms ease;
            }
            .option-item:hover:not(:disabled) {
                background: #f5f5f5;
            }
            .option-item:active:not(:disabled) {
                background: #eaeaea;
            }
            .option-item:disabled {
                cursor: default;
                opacity: 0.72;
                background: transparent;
            }
            .option-item:focus-visible {
                outline: 2px solid #0f6cbd;
                outline-offset: -2px;
            }
            .option-kind {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex: none;
                color: #616161;
            }
            .option-item:hover:not(:disabled) .option-kind {
                color: #181818;
            }
            .option-kind svg {
                width: 16px;
                height: 16px;
            }
            .option-label {
                flex: 1 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .option-audio {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex: none;
                color: #616161;
            }
            .option-audio svg {
                width: 14px;
                height: 14px;
            }
            .option-action {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex: none;
                color: #0f6cbd;
            }
            .option-action svg {
                width: 16px;
                height: 16px;
            }
            .option-item[data-phase="sent"] .option-action {
                color: #0e700e;
            }
            .option-item[data-phase="failed"] .option-action {
                color: #b10e1c;
            }
        </style>
        <div class="wrapper">
            <button type="button" class="main" aria-haspopup="menu" aria-expanded="false" aria-label="${chrome.i18n.getMessage("downloadThisMedia")}">
                <span class="icon"></span>
                <span class="label"></span>
                <span class="status"></span>
            </button><button type="button" class="close" aria-label="${chrome.i18n.getMessage("cancel")}">${DISMISS_ICON}</button>
            <div class="tooltip" role="tooltip" hidden></div>
            <div class="menu" role="menu" aria-label="${chrome.i18n.getMessage("downloadThisMedia")}" hidden></div>
        </div>
    `;

  const wrapper = root.querySelector<HTMLElement>(".wrapper")!;
  const button = root.querySelector<HTMLButtonElement>(".main")!;
  const icon = root.querySelector(".icon")!;
  const label = root.querySelector(".label")!;
  const status = root.querySelector(".status")!;
  const closeBtn = root.querySelector<HTMLButtonElement>(".close")!;
  const tooltip = root.querySelector<HTMLElement>(".tooltip")!;
  const menu = root.querySelector<HTMLElement>(".menu")!;
  let tooltipTarget: HTMLButtonElement | null = null;

  function tooltipText(): string {
    if (tooltipTarget === closeBtn) { return chrome.i18n.getMessage("cancel"); }
    if (style === "compact" && phase !== "idle") { return phaseText; }
    return chrome.i18n.getMessage("sendCurrentMediaToGhostDownloader");
  }

  function render(): void {
    wrapper.dataset.style = style;
    wrapper.dataset.phase = phase;
    wrapper.classList.toggle("expanded", isErrorExpanded);
    wrapper.classList.toggle("menu-open", isMenuOpen);
    button.setAttribute("aria-expanded", isMenuOpen ? "true" : "false");
    button.disabled = phase === "busy";
    icon.innerHTML = style === "compact" ? PHASE_ICONS[phase] : PHASE_ICONS.idle;
    label.textContent = phase === "busy" ? phaseText : chrome.i18n.getMessage("downloadThisMedia");
    status.textContent = phase === "sent" || phase === "failed" ? phaseText : "";
    tooltip.textContent = tooltipText();
    scheduleUpdate();
  }

  function setPhase(next: Phase, text = ""): void {
    phase = next;
    phaseText = text;
    clearTimeout(resetTimer);
    clearTimeout(expandTimer);
    isErrorExpanded = next === "failed";
    if (next === "sent") {
      resetTimer = window.setTimeout(() => setPhase("idle"), SENT_RESET_MS);
    }
    if (next === "failed") {
      expandTimer = window.setTimeout(() => {
        isErrorExpanded = false;
        render();
      }, ERROR_EXPAND_MS);
    }
    render();
  }

  function showTooltip(): void {
    if (isMenuOpen) { return; }
    tooltip.textContent = tooltipText();
    tooltip.classList.remove("above");
    tooltip.hidden = false;
    if (host.getBoundingClientRect().bottom + 4 + tooltip.offsetHeight > innerHeight - 8) {
      tooltip.classList.add("above");
    }
  }

  function hideTooltip(): void {
    clearTimeout(tooltipTimer);
    tooltipTarget = null;
    tooltip.hidden = true;
  }

  for (const target of [button, closeBtn]) {
    target.addEventListener("mouseenter", () => {
      hideTooltip();
      if (isMenuOpen) { return; }
      tooltipTarget = target;
      tooltipTimer = window.setTimeout(showTooltip, TOOLTIP_DELAY_MS);
    });
    target.addEventListener("mouseleave", hideTooltip);
  }

  function isEventInsideHost(event: Event): boolean {
    if (typeof event.composedPath === "function" && event.composedPath().includes(host)) {
      return true;
    }
    const target = event.target;
    return target instanceof Node && (host.contains(target) || root.contains(target));
  }

  function readAnchorRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    const rect = host.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0 || rect.left !== 0 || rect.top !== 0) {
      return rect;
    }
    const left = parseFloat(host.style.left) || 0;
    const top = parseFloat(host.style.top) || 0;
    const width = host.offsetWidth || 112;
    const height = host.offsetHeight || 32;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  function positionMenu(): void {
    if (!isMenuOpen) { return; }
    menu.classList.remove("above", "align-left");
    menu.style.minWidth = "";
    menu.style.maxWidth = "";
    menu.style.maxHeight = "";
    menu.style.transform = "";

    const anchorRect = readAnchorRect();
    const menuRect = menu.getBoundingClientRect();
    const fallbackHeight = Math.min(280, menuOptions.length * 36 + Math.max(0, menuOptions.length - 1) * 2 + 12);
    const naturalWidth = menuRect.width || menu.offsetWidth || 212;
    const menuHeight = menuRect.height || menu.offsetHeight || fallbackHeight;

    const margin = 8;
    const gap = 6;
    let boundsLeft = margin;
    let boundsTop = margin;
    let boundsRight = innerWidth - margin;
    let boundsBottom = innerHeight - margin;

    const isClippedParent = Boolean(
      host.parentElement
      && host.parentElement !== document.documentElement
      && host.parentElement !== document.fullscreenElement
      && isClippedContainingBlock(host.parentElement),
    );
    if (isClippedParent && host.parentElement) {
      const containerRect = host.parentElement.getBoundingClientRect();
      if (containerRect.width > 0 && containerRect.height > 0) {
        boundsLeft = Math.max(boundsLeft, containerRect.left + 4);
        boundsTop = Math.max(boundsTop, containerRect.top + 4);
        boundsRight = Math.min(boundsRight, containerRect.right - 4);
        boundsBottom = Math.min(boundsBottom, containerRect.bottom - 4);
      }
    }

    const availableWidth = Math.floor(boundsRight - boundsLeft);
    let effectiveWidth = naturalWidth;
    if (availableWidth > 0 && availableWidth < 248) {
      const cappedWidth = Math.max(120, availableWidth);
      menu.style.maxWidth = `${cappedWidth}px`;
      if (cappedWidth < 196) {
        menu.style.minWidth = `${cappedWidth}px`;
      }
      effectiveWidth = Math.min(naturalWidth, cappedWidth);
    }

    const spaceBelow = boundsBottom - (anchorRect.bottom + gap);
    const spaceAbove = (anchorRect.top - gap) - boundsTop;
    const shouldFlipAbove = menuHeight > spaceBelow && spaceAbove > spaceBelow;
    const availSpace = shouldFlipAbove ? spaceAbove : spaceBelow;
    if (shouldFlipAbove) {
      menu.classList.add("above");
    }
    if (availSpace < menuHeight) {
      menu.style.maxHeight = `${Math.min(280, Math.max(72, Math.floor(availSpace)))}px`;
    }

    const spaceRightAligned = anchorRect.right - boundsLeft;
    const spaceLeftAligned = boundsRight - anchorRect.left;
    const shouldAlignLeft = anchorRect.right - effectiveWidth < boundsLeft && spaceLeftAligned > spaceRightAligned;
    if (shouldAlignLeft) {
      menu.classList.add("align-left");
    }

    const finalLeft = shouldAlignLeft ? anchorRect.left : anchorRect.right - effectiveWidth;
    const finalRight = finalLeft + effectiveWidth;
    let shiftX = 0;
    if (finalRight > boundsRight) {
      shiftX = boundsRight - finalRight;
    }
    if (finalLeft + shiftX < boundsLeft) {
      shiftX = boundsLeft - finalLeft;
    }
    if (Math.abs(shiftX) >= 1) {
      menu.style.transform = `translateX(${Math.round(shiftX)}px)`;
    }
  }

  function menuItemElements(): HTMLButtonElement[] {
    return Array.from(menu.querySelectorAll<HTMLButtonElement>(".option-item"));
  }

  function focusOptionAt(index: number): void {
    const items = menuItemElements();
    if (items.length === 0) { return; }
    const clamped = ((index % items.length) + items.length) % items.length;
    focusedOptionIndex = clamped;
    items.forEach((item, i) => {
      item.tabIndex = i === clamped ? 0 : -1;
    });
    items[clamped].focus();
  }

  function focusEdgeOption(edge: "first" | "last"): void {
    const items = menuItemElements();
    if (items.length === 0) { return; }
    const start = edge === "first" ? 0 : items.length - 1;
    const step = edge === "first" ? 1 : -1;
    for (let i = start; i >= 0 && i < items.length; i += step) {
      if (!items[i].disabled) {
        focusOptionAt(i);
        return;
      }
    }
  }

  function moveOptionFocus(step: 1 | -1): void {
    const items = menuItemElements();
    if (items.length === 0) { return; }
    const active = root.activeElement instanceof HTMLButtonElement ? items.indexOf(root.activeElement) : -1;
    const current = active !== -1 ? active : focusedOptionIndex;
    const start = current === -1 ? (step === 1 ? 0 : items.length - 1) : current + step;
    for (let offset = 0; offset < items.length; offset += 1) {
      const candidate = ((start + offset * step) % items.length + items.length) % items.length;
      if (!items[candidate].disabled) {
        focusOptionAt(candidate);
        return;
      }
    }
  }

  function setOptionPhase(
    itemEl: HTMLButtonElement,
    option: DownloadOption,
    next: Phase,
    errorMessage = "",
  ): void {
    const state = optionStates.get(itemEl);
    if (!state) { return; }
    const sessionId = menuSessionId;
    clearTimeout(state.resetTimer);
    state.resetTimer = 0;
    state.phase = next;

    itemEl.dataset.phase = next;
    itemEl.disabled = next === "busy";
    itemEl.setAttribute("aria-disabled", next === "busy" ? "true" : "false");

    const actionEl = itemEl.querySelector<HTMLElement>(".option-action");
    if (actionEl) {
      actionEl.innerHTML = OPTION_ACTION_ICONS[next];
    }

    if (next === "failed") {
      const reason = errorMessage || chrome.i18n.getMessage("errorSendFailed");
      itemEl.title = reason;
      itemEl.setAttribute("aria-label", `${option.label}: ${reason}`);
      state.resetTimer = window.setTimeout(() => {
        if (isMenuOpen && sessionId === menuSessionId) {
          setOptionPhase(itemEl, option, "idle");
        }
      }, OPTION_FAILED_RESET_MS);
    } else if (next === "sent") {
      itemEl.removeAttribute("title");
      itemEl.setAttribute("aria-label", `${option.label}: ${chrome.i18n.getMessage("sent")}`);
      state.resetTimer = window.setTimeout(() => {
        if (isMenuOpen && sessionId === menuSessionId) {
          setOptionPhase(itemEl, option, "idle");
        }
      }, SENT_RESET_MS);
    } else {
      itemEl.removeAttribute("title");
      itemEl.setAttribute("aria-label", option.label);
    }
  }

  async function sendOptionDownload(option: DownloadOption, itemEl: HTMLButtonElement): Promise<void> {
    const state = optionStates.get(itemEl);
    if (!state || state.phase === "busy") { return; }
    const sessionId = menuSessionId;
    const targetMedia = menuMedia;
    setOptionPhase(itemEl, option, "busy");

    try {
      const result = await chrome.runtime.sendMessage({
        type: "page_download_media",
        selection: option.selection,
        href: location.href,
        title: document.title,
      });
      const ok = Boolean(result?.ok);
      const message = result?.message || (ok ? "" : chrome.i18n.getMessage("errorSendFailed"));
      window.__gdPageMedia?.markDispatchResult?.(targetMedia, ok, message);
      if (!isMenuOpen || sessionId !== menuSessionId) { return; }
      setOptionPhase(itemEl, option, ok ? "sent" : "failed", message);
    } catch (error) {
      const message = error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed");
      window.__gdPageMedia?.markDispatchResult?.(targetMedia, false, message);
      if (!isMenuOpen || sessionId !== menuSessionId) { return; }
      setOptionPhase(itemEl, option, "failed", message);
    }
  }

  function buildOptionElement(option: DownloadOption, index: number): HTMLButtonElement {
    const itemEl = document.createElement("button");
    itemEl.type = "button";
    itemEl.className = "option-item";
    itemEl.setAttribute("role", "menuitem");
    itemEl.tabIndex = index === 0 ? 0 : -1;
    itemEl.dataset.optionId = option.id;
    itemEl.dataset.kind = option.kind;
    itemEl.dataset.phase = "idle";
    itemEl.setAttribute("aria-label", option.label);
    itemEl.setAttribute("aria-disabled", "false");

    const kindEl = document.createElement("span");
    kindEl.className = "option-kind";
    kindEl.innerHTML = OPTION_KIND_ICONS[option.kind];
    itemEl.appendChild(kindEl);

    const labelEl = document.createElement("span");
    labelEl.className = "option-label";
    labelEl.textContent = option.label;
    itemEl.appendChild(labelEl);

    if (option.hasAudio) {
      const audioEl = document.createElement("span");
      audioEl.className = "option-audio";
      audioEl.setAttribute("aria-hidden", "true");
      audioEl.innerHTML = AUDIO_TRACK_ICON;
      itemEl.appendChild(audioEl);
    }

    const actionEl = document.createElement("span");
    actionEl.className = "option-action";
    actionEl.innerHTML = OPTION_ACTION_ICONS.idle;
    itemEl.appendChild(actionEl);

    optionStates.set(itemEl, { phase: "idle", resetTimer: 0 });
    itemEl.addEventListener("focus", () => {
      focusedOptionIndex = index;
    });
    itemEl.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void sendOptionDownload(option, itemEl);
    });
    return itemEl;
  }

  function onDocumentOutsidePointerDown(event: Event): void {
    if (!isMenuOpen || isEventInsideHost(event)) { return; }
    closeMenu();
  }

  function onMenuKeyEvent(event: KeyboardEvent): void {
    if (!isMenuOpen || handledMenuKeyEvents.has(event)) { return; }
    const key = event.key;
    if (key === "Escape") {
      handledMenuKeyEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      closeMenu({ restoreFocus: true });
      return;
    }
    if (key === "ArrowDown") {
      handledMenuKeyEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      moveOptionFocus(1);
      return;
    }
    if (key === "ArrowUp") {
      handledMenuKeyEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      moveOptionFocus(-1);
      return;
    }
    if (key === "Home") {
      handledMenuKeyEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      focusEdgeOption("first");
      return;
    }
    if (key === "End") {
      handledMenuKeyEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      focusEdgeOption("last");
      return;
    }
    if (key === "Enter" || key === " ") {
      const active = root.activeElement;
      if (active instanceof HTMLButtonElement && active.classList.contains("option-item") && menu.contains(active)) {
        const items = menuItemElements();
        const index = items.indexOf(active);
        const option = index >= 0 ? menuOptions[index] : undefined;
        if (option) {
          handledMenuKeyEvents.add(event);
          event.preventDefault();
          event.stopPropagation();
          void sendOptionDownload(option, active);
        }
      }
    }
  }

  function closeMenu(options?: { restoreFocus?: boolean }): void {
    if (!isMenuOpen) { return; }
    isMenuOpen = false;
    menuSessionId += 1;
    for (const state of optionStates.values()) {
      clearTimeout(state.resetTimer);
    }
    optionStates.clear();
    menuOptions = [];
    menuMedia = null;
    focusedOptionIndex = -1;

    document.removeEventListener("pointerdown", onDocumentOutsidePointerDown, true);
    document.removeEventListener("mousedown", onDocumentOutsidePointerDown, true);
    document.removeEventListener("keydown", onMenuKeyEvent, true);

    menu.hidden = true;
    menu.classList.remove("above", "align-left");
    menu.style.minWidth = "";
    menu.style.maxWidth = "";
    menu.style.maxHeight = "";
    menu.style.transform = "";
    menu.textContent = "";

    wrapper.classList.remove("menu-open");
    button.setAttribute("aria-expanded", "false");

    if (options?.restoreFocus) {
      button.focus();
    }
    if (isVisible && !isHoveringButton && !downloadInFlight && !isDragging) {
      resetIdleTimer();
    }
  }

  function openMenu(media: HTMLVideoElement, options: ReadonlyArray<DownloadOption>): void {
    closeMenu();
    hideTooltip();
    clearTimeout(idleTimer);

    isMenuOpen = true;
    menuSessionId += 1;
    menuMedia = media;
    menuOptions = options;
    focusedOptionIndex = -1;

    menu.textContent = "";
    options.forEach((option, index) => {
      menu.appendChild(buildOptionElement(option, index));
    });
    menu.hidden = false;
    wrapper.classList.add("menu-open");
    button.setAttribute("aria-expanded", "true");

    document.addEventListener("pointerdown", onDocumentOutsidePointerDown, true);
    document.addEventListener("mousedown", onDocumentOutsidePointerDown, true);
    document.addEventListener("keydown", onMenuKeyEvent, true);

    positionMenu();
    scheduleUpdate();
  }

  menu.addEventListener("keydown", onMenuKeyEvent);
  menu.addEventListener("wheel", (event) => {
    event.stopPropagation();
  }, { passive: true });
  menu.addEventListener("mouseup", (event) => {
    event.stopPropagation();
  });
  menu.addEventListener("pointerup", (event) => {
    event.stopPropagation();
  });

  function showButton(): void {
    if (isVisible) { return; }
    isVisible = true;
    host.style.display = "block";
    void host.offsetHeight;
    host.style.opacity = "1";
  }

  function hideButton(): void {
    closeMenu();
    if (!isVisible) { return; }
    isVisible = false;
    isHoveringButton = false;
    hideTooltip();
    host.style.opacity = "0";
  }

  function resetIdleTimer(): void {
    clearTimeout(idleTimer);
    if (isMenuOpen) { return; }
    idleTimer = window.setTimeout(() => {
      if (!isHoveringButton && !isMenuOpen) { hideButton(); }
    }, IDLE_TIMEOUT_MS);
  }

  host.addEventListener("transitionend", () => {
    if (host.style.opacity === "0") {
      host.style.display = "none";
    }
  });

  host.addEventListener("mouseenter", () => {
    isHoveringButton = true;
    clearTimeout(idleTimer);
  });

  host.addEventListener("mouseleave", () => {
    isHoveringButton = false;
    resetIdleTimer();
    scheduleUpdate();
  });

  function captureLockedMedia(active: ActiveMedia): LockedMedia {
    if (isMenuOpen && lockedMedia && lockedMedia.media !== active.media) {
      closeMenu();
    }
    lockedMedia = {
      media: active.media,
      rect: active.rect,
      poster: active.media.poster || "",
      linkUrl: active.media.closest<HTMLAnchorElement>("a[href]")?.href ?? "",
    };
    return lockedMedia;
  }

  function resolveMountContainer(media: HTMLVideoElement | null): Element {
    const fullscreen = document.fullscreenElement;
    if (fullscreen && (!media || fullscreen.contains(media))) {
      return fullscreen;
    }
    if (!media || !media.isConnected) {
      return document.documentElement;
    }
    const card = media.closest("a, li, article");
    if (card instanceof HTMLElement && card !== document.body && card !== document.documentElement) {
      const cardRect = card.getBoundingClientRect();
      const videoRect = media.getBoundingClientRect();
      if (cardRect.width >= videoRect.width * 0.8 && cardRect.height >= videoRect.height * 0.8) {
        return card;
      }
    }
    if (media.parentElement instanceof HTMLElement && media.parentElement !== document.body) {
      return media.parentElement;
    }
    return document.documentElement;
  }

  function syncMountContainer(media: HTMLVideoElement | null): void {
    if (!enabled) { return; }
    if (host.isConnected && (isHoveringButton || isDragging || downloadInFlight || isMenuOpen)) { return; }
    const target = resolveMountContainer(media);
    if (host.parentElement === target && host.isConnected) { return; }
    try {
      target.appendChild(host);
    } catch {
      document.documentElement?.appendChild(host);
    }
  }

  function isPointInRect(x: number, y: number, rect: DOMRect): boolean {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function currentMousePoint(): { x: number; y: number } | undefined {
    return lastMouseX >= 0 && lastMouseY >= 0 ? { x: lastMouseX, y: lastMouseY } : undefined;
  }

  function isClippedContainingBlock(el: Element): boolean {
    if (typeof getComputedStyle !== "function") { return false; }
    const cs = getComputedStyle(el);
    const clips = cs.overflow === "hidden" || cs.overflow === "clip"
      || cs.overflowX === "hidden" || cs.overflowX === "clip"
      || cs.overflowY === "hidden" || cs.overflowY === "clip";
    if (!clips) { return false; }
    return cs.transform !== "none"
      || cs.filter !== "none"
      || Boolean(cs.backdropFilter && cs.backdropFilter !== "none")
      || /\b(paint|layout|strict|content)\b/.test(cs.contain || "")
      || /\b(transform|filter)\b/.test(cs.willChange || "");
  }

  function isMouseOverButtonArea(): boolean {
    const left = parseFloat(host.style.left);
    const top = parseFloat(host.style.top);
    const width = host.offsetWidth || 112;
    const height = host.offsetHeight || 32;
    if (!Number.isFinite(left) || !Number.isFinite(top)) { return false; }
    return lastMouseX >= left && lastMouseX <= left + width
        && lastMouseY >= top && lastMouseY <= top + height;
  }

  function tryShowHoveredMedia(): void {
    if (!enabled) { return; }
    const point = currentMousePoint();
    if (!point) { return; }
    const active = findActiveMedia(point);
    if (!active || !isPointInRect(point.x, point.y, active.rect)) { return; }
    if (dismissedMedia.has(active.media)) { return; }
    captureLockedMedia(active);
    syncMountContainer(active.media);
    showButton();
    resetIdleTimer();
    scheduleUpdate();
  }

  function onMouseMoveFrame(): void {
    mouseMoveQueued = false;
    if (!enabled || isHoveringButton || downloadInFlight || isDragging || isMenuOpen) { return; }
    tryShowHoveredMedia();
  }

  function onMediaActivity(): void {
    if (!enabled) { return; }
    if (!isVisible && !isHoveringButton && !downloadInFlight && !isDragging && !isMenuOpen) {
      tryShowHoveredMedia();
      return;
    }
    scheduleUpdate();
  }

  function onAncestorTransitionEnd(event: TransitionEvent): void {
    if (event.target === host || !isVisible) { return; }
    if (host.parentElement && event.target instanceof Node && (event.target as Node).contains(host)) {
      scheduleUpdate();
    }
  }

  function updatePosition(): void {
    updateQueued = false;
    if (!enabled || !isVisible) {
      return;
    }
    if (!host.isConnected && !downloadInFlight && !isMenuOpen) {
      if (isHoveringButton && (!lockedMedia || (!lockedMedia.media.isConnected && !isMouseOverButtonArea()))) {
        isHoveringButton = false;
        resetIdleTimer();
      }
    }

    const keepLocked = (isHoveringButton || downloadInFlight || isDragging || isMenuOpen) && lockedMedia !== null;
    let rect: DOMRect | null = null;
    if (keepLocked && lockedMedia) {
      if (!host.isConnected) {
        syncMountContainer(lockedMedia.media);
      }
      if (lockedMedia.media.isConnected) {
        const currentRect = lockedMedia.media.getBoundingClientRect();
        if (currentRect.width >= 120 && currentRect.height >= 80) {
          lockedMedia.rect = currentRect;
        }
      }
      rect = lockedMedia.rect;
    } else {
      const selected = findActiveMedia(currentMousePoint());
      if (selected && !dismissedMedia.has(selected.media)) {
        captureLockedMedia(selected);
        syncMountContainer(selected.media);
        rect = selected.rect;
      } else {
        hideButton();
        lockedMedia = null;
        return;
      }
    }

    const gap = 8;
    const inset = 8;
    const buttonWidth = host.offsetWidth || 112;
    const buttonHeight = host.offsetHeight || 32;
    let left = rect.width >= buttonWidth + inset * 2
      ? rect.right - buttonWidth - inset
      : rect.left + (rect.width - buttonWidth) / 2;
    let top = rect.top + inset;

    left += dragOffsetX;
    top += dragOffsetY;

    const maxLeft = Math.max(gap, innerWidth - buttonWidth - gap);
    const maxTop = Math.max(gap, innerHeight - buttonHeight - gap);
    let clampedLeft = Math.max(gap, Math.min(left, maxLeft));
    let clampedTop = Math.max(gap, Math.min(top, maxTop));

    if (
      host.parentElement
      && host.parentElement !== document.documentElement
      && host.parentElement !== document.fullscreenElement
      && isClippedContainingBlock(host.parentElement)
    ) {
      const containerRect = host.parentElement.getBoundingClientRect();
      if (containerRect.width > 0 && containerRect.height > 0) {
        const containerMaxLeft = Math.max(containerRect.left, containerRect.right - buttonWidth);
        const containerMaxTop = Math.max(containerRect.top, containerRect.bottom - buttonHeight);
        clampedLeft = Math.max(containerRect.left, Math.min(clampedLeft, containerMaxLeft));
        clampedTop = Math.max(containerRect.top, Math.min(clampedTop, containerMaxTop));
      }
    }

    host.style.left = `${clampedLeft}px`;
    host.style.top = `${clampedTop}px`;

    // Compensate when an ancestor (e.g. transform/contain) creates a non-viewport containing block.
    if (host.parentElement && host.parentElement !== document.documentElement) {
      const actual = host.getBoundingClientRect();
      if (actual.width > 0 || actual.height > 0) {
        const dx = clampedLeft - actual.left;
        const dy = clampedTop - actual.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
          host.style.left = `${clampedLeft + dx}px`;
          host.style.top = `${clampedTop + dy}px`;
        }
      }
    }

    if (isMenuOpen) {
      positionMenu();
    }
  }

  function enableOverlay(): void {
    enabled = true;
    dismissedMedia = new WeakSet();
    syncMountContainer(findActiveMedia()?.media ?? null);
    document.addEventListener("mousemove", onMouseMove, { passive: true });
    document.addEventListener("fullscreenchange", scheduleUpdate);
    document.addEventListener("transitionend", onAncestorTransitionEnd, true);
    if (positionTimer) { clearInterval(positionTimer); }
    positionTimer = window.setInterval(() => {
      if (isVisible) { scheduleUpdate(); }
      else { tryShowHoveredMedia(); }
    }, 1000);
  }

  function disableOverlay(): void {
    enabled = false;
    closeMenu();
    isHoveringButton = false;
    lockedMedia = null;
    dismissedMedia = new WeakSet();
    hideButton();
    host.remove();
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("fullscreenchange", scheduleUpdate);
    document.removeEventListener("transitionend", onAncestorTransitionEnd, true);
    clearTimeout(idleTimer);
    if (positionTimer) {
      clearInterval(positionTimer);
      positionTimer = 0;
    }
  }

  function onMouseMove(event: MouseEvent): void {
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
    if (!mouseMoveQueued) {
      mouseMoveQueued = true;
      requestAnimationFrame(onMouseMoveFrame);
    }
  }

  function scheduleUpdate(): void {
    if (updateQueued) { return; }
    updateQueued = true;
    requestAnimationFrame(updatePosition);
  }

  async function downloadMedia(): Promise<void> {
    if (downloadInFlight) { return; }
    const active = isHoveringButton && lockedMedia ? null : findActiveMedia(currentMousePoint());
    const target = active ? captureLockedMedia(active) : lockedMedia;
    const media = target?.media;
    if (!media) {
      setPhase("failed", chrome.i18n.getMessage("errorNoMediaDetected"));
      return;
    }

    const pageMedia = window.__gdPageMedia;
    if (!pageMedia?.selectMediaForElement) {
      setPhase("failed", chrome.i18n.getMessage("errorExtensionNotReady"));
      return;
    }

    downloadInFlight = true;
    setPhase("busy", chrome.i18n.getMessage("resolving"));

    const onState = (next: VideoSessionState) => {
      if (next === "waiting") { setPhase("busy", chrome.i18n.getMessage("waitingForResource")); }
      else if (next === "resolving" || next === "dispatched") { setPhase("busy", chrome.i18n.getMessage("sending")); }
    };

    try {
      const resolution = await pageMedia.selectMediaForElement(media, {
        poster: media.poster || target?.poster || "",
        linkUrl: media.closest<HTMLAnchorElement>("a[href]")?.href || target?.linkUrl || "",
      }, onState);
      if (!resolution || resolution.kind === "refused") {
        setPhase("failed", resolution?.message || chrome.i18n.getMessage("errorCannotLocateMedia"));
        return;
      }
      if (resolution.kind !== "selection") {
        setPhase("failed", chrome.i18n.getMessage("errorCannotLocateMedia"));
        return;
      }
      if (resolution.options && resolution.options.length > 1) {
        if (!enabled || dismissedMedia.has(media)) {
          setPhase("idle");
          return;
        }
        setPhase("idle");
        openMenu(media, resolution.options);
        return;
      }
      const result = await chrome.runtime.sendMessage({
        type: "page_download_media",
        selection: resolution.selection,
        href: location.href,
        title: document.title,
      });
      const ok = Boolean(result?.ok);
      if (ok) {
        setPhase("sent", chrome.i18n.getMessage("sent"));
      } else {
        setPhase("failed", result?.message || chrome.i18n.getMessage("errorSendFailed"));
      }
      pageMedia.markDispatchResult?.(media, ok, result?.message || "");
    } catch (error) {
      const message = error instanceof Error ? error.message : chrome.i18n.getMessage("errorSendFailed");
      setPhase("failed", message);
      pageMedia.markDispatchResult?.(media, false, message);
    } finally {
      downloadInFlight = false;
      if (!isMenuOpen) {
        resetIdleTimer();
      }
    }
  }

  closeBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    const targetMedia = lockedMedia?.media ?? findActiveMedia(currentMousePoint())?.media;
    if (targetMedia) {
      dismissedMedia.add(targetMedia);
    }
    lockedMedia = null;
    hideButton();
  });

  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartLeft = 0;
  let dragStartTop = 0;
  let didDrag = false;

  function onDragMove(event: MouseEvent): void {
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    if (!isDragging) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) { return; }
      isDragging = true;
      closeMenu();
      host.style.transition = "none";
    }
    host.style.left = `${dragStartLeft + dx}px`;
    host.style.top = `${dragStartTop + dy}px`;
  }

  function onDragEnd(event: MouseEvent): void {
    document.removeEventListener("mousemove", onDragMove);
    document.removeEventListener("mouseup", onDragEnd, true);
    if (isDragging) {
      dragOffsetX += event.clientX - dragStartX;
      dragOffsetY += event.clientY - dragStartY;
      host.style.transition = `opacity ${FADE_DURATION_MS}ms ease`;
      didDrag = true;
      isDragging = false;
      scheduleUpdate();
    }
  }

  host.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });

  host.addEventListener("auxclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });

  host.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });

  host.addEventListener("mousedown", (event) => {
    event.stopPropagation();
    const origin = event.composedPath()[0] as Element | undefined;
    if (origin?.closest?.(".menu")) {
      return;
    }
    if (origin?.closest?.(".close")) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    hideTooltip();
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragStartLeft = parseFloat(host.style.left) || 0;
    dragStartTop = parseFloat(host.style.top) || 0;
    isDragging = false;
    didDrag = false;
    document.addEventListener("mousemove", onDragMove);
    document.addEventListener("mouseup", onDragEnd, true);
  });

  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (didDrag) { didDrag = false; return; }
    if (isMenuOpen) {
      closeMenu();
      return;
    }
    void downloadMedia();
  });

  addEventListener("resize", scheduleUpdate, { passive: true });
  addEventListener("scroll", scheduleUpdate, { passive: true });
  document.addEventListener("play", onMediaActivity, true);
  document.addEventListener("playing", onMediaActivity, true);
  document.addEventListener("pause", scheduleUpdate, true);
  document.addEventListener("loadedmetadata", onMediaActivity, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "media_button_set_enabled") { return; }
    Boolean(message.enabled) ? enableOverlay() : disableOverlay();
    sendResponse({ ok: true });
  });

  chrome.runtime.sendMessage({ type: "page_media_button_state" }, (result) => {
    const lastError = chrome.runtime.lastError;
    if (!lastError && result?.enabled === false) {
      disableOverlay();
      return;
    }
    enableOverlay();
  });

  chrome.storage.local.get({ [MEDIA_BUTTON_STYLE_KEY]: "standard" }, (result) => {
    style = result[MEDIA_BUTTON_STYLE_KEY] as MediaButtonStyle;
    render();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[MEDIA_BUTTON_STYLE_KEY]) { return; }
    style = (changes[MEDIA_BUTTON_STYLE_KEY].newValue ?? "standard") as MediaButtonStyle;
    render();
  });

  render();

  window.GhostDownloaderMediaButton = {
    installed: true,
  };
})();
