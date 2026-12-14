import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  BUILT_IN_BROWSER_CHANNELS,
  type BuiltInBrowserFloatingChatAction,
  type BuiltInBrowserFloatingChatInteraction,
  type BuiltInBrowserFloatingChatPayload,
  type BuiltInBrowserFloatingChatRequest,
  type BuiltInBrowserFloatingPlacement,
  type BuiltInBrowserFloatingVerticalSnap,
  type BuiltInBrowserViewBounds,
} from '@shared/built-in-browser'
import { type BrowserWindow, type Session, session, type WebContents, WebContentsView } from 'electron'

export const FLOATING_CHAT_GUTTER = 0
export const FLOATING_CHAT_MARGIN = 24
export const FLOATING_CHAT_MIN_WIDTH = 396
export const FLOATING_CHAT_MAX_WIDTH = 630
export const FLOATING_CHAT_RESIZE_MIN_CARD_WIDTH = 340
export const FLOATING_CHAT_RESIZE_MAX_RATIO = 0.85
export const FLOATING_CHAT_WIDTH_RATIO = 0.324
export const FLOATING_CHAT_HORIZONTAL_EDGE_SNAP_PX = 20
export const FLOATING_CHAT_MIN_HEIGHT = 90
export const FLOATING_CHAT_MAX_HEIGHT = 224

const DEFAULT_PLACEMENT: BuiltInBrowserFloatingPlacement = {
  verticalSnap: 'bottom',
  horizontalRatio: 1,
  customWidth: null,
}

const SNAP_MIN_DURATION_MS = 135
const SNAP_MAX_DURATION_MS = 225
const SNAP_FRAME_MS = 16

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function resolveWidthLimits(pageBounds: BuiltInBrowserViewBounds): {
  availableWidth: number
  minResizableOverlayWidth: number
  maxResizableOverlayWidth: number
} {
  const availableWidth = Math.max(120, Math.floor(pageBounds.width - FLOATING_CHAT_MARGIN * 2))
  const minResizableOverlayWidth = Math.min(
    availableWidth,
    FLOATING_CHAT_RESIZE_MIN_CARD_WIDTH + FLOATING_CHAT_GUTTER * 2
  )
  const maxResizableOverlayWidth = Math.min(
    availableWidth,
    Math.max(960, Math.round(pageBounds.width * FLOATING_CHAT_RESIZE_MAX_RATIO))
  )
  return { availableWidth, minResizableOverlayWidth, maxResizableOverlayWidth }
}

export function computeFloatingChatBounds(
  pageBounds: BuiltInBrowserViewBounds,
  contentHeight = FLOATING_CHAT_MIN_HEIGHT,
  placement: BuiltInBrowserFloatingPlacement = DEFAULT_PLACEMENT
): BuiltInBrowserViewBounds {
  const { availableWidth, minResizableOverlayWidth, maxResizableOverlayWidth } = resolveWidthLimits(pageBounds)
  let width: number
  if (placement.customWidth !== null && Number.isFinite(placement.customWidth)) {
    const requestedOverlayWidth = Math.round(placement.customWidth) + FLOATING_CHAT_GUTTER * 2
    width = clamp(requestedOverlayWidth, minResizableOverlayWidth, maxResizableOverlayWidth)
  } else {
    const desiredWidth = Math.round(pageBounds.width * FLOATING_CHAT_WIDTH_RATIO)
    const targetWidth = Math.min(FLOATING_CHAT_MAX_WIDTH, Math.max(FLOATING_CHAT_MIN_WIDTH, desiredWidth))
    width = Math.min(targetWidth, availableWidth)
  }
  const availableHeight = Math.max(FLOATING_CHAT_MIN_HEIGHT, Math.floor(pageBounds.height - FLOATING_CHAT_MARGIN * 2))
  const height = Math.min(
    availableHeight,
    Math.min(FLOATING_CHAT_MAX_HEIGHT, Math.max(FLOATING_CHAT_MIN_HEIGHT, Math.ceil(contentHeight)))
  )
  const minX = Math.round(pageBounds.x + FLOATING_CHAT_MARGIN)
  const maxX = Math.max(minX, Math.round(pageBounds.x + pageBounds.width - width - FLOATING_CHAT_MARGIN))
  const x = Math.round(minX + (maxX - minX) * clamp(placement.horizontalRatio, 0, 1))
  const topY = Math.round(pageBounds.y + FLOATING_CHAT_MARGIN)
  const bottomY = Math.max(topY, Math.round(pageBounds.y + pageBounds.height - height - FLOATING_CHAT_MARGIN))
  const y = placement.verticalSnap === 'top' ? topY : bottomY
  return { x, y, width, height }
}

export function computeDraggedFloatingBounds(
  pageBounds: BuiltInBrowserViewBounds,
  anchorBounds: BuiltInBrowserViewBounds,
  dx: number,
  dy: number
): BuiltInBrowserViewBounds {
  const minX = Math.round(pageBounds.x + FLOATING_CHAT_MARGIN)
  const maxX = Math.max(minX, Math.round(pageBounds.x + pageBounds.width - anchorBounds.width - FLOATING_CHAT_MARGIN))
  const minY = Math.round(pageBounds.y + FLOATING_CHAT_MARGIN)
  const maxY = Math.max(minY, Math.round(pageBounds.y + pageBounds.height - anchorBounds.height - FLOATING_CHAT_MARGIN))
  return {
    x: clamp(Math.round(anchorBounds.x + dx), minX, maxX),
    y: clamp(Math.round(anchorBounds.y + dy), minY, maxY),
    width: anchorBounds.width,
    height: anchorBounds.height,
  }
}

export function computeHorizontalRatio(
  pageBounds: BuiltInBrowserViewBounds,
  x: number,
  width: number,
  applyEdgeMagnet = true
): number {
  const minX = Math.round(pageBounds.x + FLOATING_CHAT_MARGIN)
  const maxX = Math.max(minX, Math.round(pageBounds.x + pageBounds.width - width - FLOATING_CHAT_MARGIN))
  const spanX = maxX - minX
  if (spanX <= 0) return 1
  if (applyEdgeMagnet) {
    if (x - minX <= FLOATING_CHAT_HORIZONTAL_EDGE_SNAP_PX) return 0
    if (maxX - x <= FLOATING_CHAT_HORIZONTAL_EDGE_SNAP_PX) return 1
  }
  return clamp((x - minX) / spanX, 0, 1)
}

export function snapDraggedFloatingPlacement(
  pageBounds: BuiltInBrowserViewBounds,
  currentBounds: BuiltInBrowserViewBounds,
  customWidth: number | null
): BuiltInBrowserFloatingPlacement {
  const centerY = currentBounds.y + currentBounds.height / 2
  const pageMidY = pageBounds.y + pageBounds.height / 2
  const verticalSnap: BuiltInBrowserFloatingVerticalSnap = centerY < pageMidY ? 'top' : 'bottom'
  const horizontalRatio = computeHorizontalRatio(pageBounds, currentBounds.x, currentBounds.width, true)
  return { verticalSnap, horizontalRatio, customWidth }
}

export function computeResizedFloatingBounds(
  pageBounds: BuiltInBrowserViewBounds,
  anchorBounds: BuiltInBrowserViewBounds,
  edge: 'left' | 'right',
  dx: number
): BuiltInBrowserViewBounds {
  const { minResizableOverlayWidth, maxResizableOverlayWidth } = resolveWidthLimits(pageBounds)
  const minX = Math.round(pageBounds.x + FLOATING_CHAT_MARGIN)
  const maxRight = Math.round(pageBounds.x + pageBounds.width - FLOATING_CHAT_MARGIN)
  if (edge === 'left') {
    const anchorRight = anchorBounds.x + anchorBounds.width
    const maxFromRight = Math.max(minResizableOverlayWidth, Math.min(maxResizableOverlayWidth, anchorRight - minX))
    const width = clamp(Math.round(anchorBounds.width - dx), minResizableOverlayWidth, maxFromRight)
    return {
      x: anchorRight - width,
      y: anchorBounds.y,
      width,
      height: anchorBounds.height,
    }
  }
  const anchorLeft = anchorBounds.x
  const maxFromLeft = Math.max(minResizableOverlayWidth, Math.min(maxResizableOverlayWidth, maxRight - anchorLeft))
  const width = clamp(Math.round(anchorBounds.width + dx), minResizableOverlayWidth, maxFromLeft)
  return {
    x: anchorLeft,
    y: anchorBounds.y,
    width,
    height: anchorBounds.height,
  }
}

export function placementFromResizedBounds(
  pageBounds: BuiltInBrowserViewBounds,
  bounds: BuiltInBrowserViewBounds,
  verticalSnap: BuiltInBrowserFloatingVerticalSnap
): BuiltInBrowserFloatingPlacement {
  return {
    verticalSnap,
    horizontalRatio: computeHorizontalRatio(pageBounds, bounds.x, bounds.width, false),
    customWidth: Math.max(FLOATING_CHAT_RESIZE_MIN_CARD_WIDTH, bounds.width - FLOATING_CHAT_GUTTER * 2),
  }
}

function resolvePreloadPath(): string {
  const adjacent = path.join(__dirname, '../preload/floating-chat.js')
  if (existsSync(adjacent)) return adjacent
  return path.join(__dirname, '../../out/preload/floating-chat.js')
}

function buildOverlayHtml(): string {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  :root {
    --surface: rgba(255, 255, 255, 0.96);
    --surface-hover: #f3f4f6;
    --border: #dee2e6;
    --text-primary: #111827;
    --text-secondary: #4b5563;
    --text-tertiary: #868e96;
    --warning: #d97706;
    --error: #dc2626;
    --accent: #228be6;
    --disabled-bg: #dee2e6;
    --stop-bg: #1f2937;
  }
  :root[data-theme="dark"] {
    --surface: rgba(36, 36, 36, 0.96);
    --surface-hover: rgba(255, 255, 255, 0.08);
    --border: #424242;
    --text-primary: #f3f4f6;
    --text-secondary: #d1d5db;
    --text-tertiary: #9ca3af;
    --warning: #fbbf24;
    --error: #f87171;
    --disabled-bg: #4b5563;
    --stop-bg: #f3f4f6;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    background: transparent;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  body {
    padding: ${FLOATING_CHAT_GUTTER}px;
    position: relative;
  }
  body.dragging, body.dragging * {
    cursor: grabbing !important;
    user-select: none !important;
  }
  body.resizing, body.resizing * {
    cursor: ew-resize !important;
    user-select: none !important;
  }
  .resize-edge {
    position: fixed;
    top: 10px;
    bottom: 10px;
    width: 8px;
    cursor: ew-resize;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .resize-edge-left { left: 0; }
  .resize-edge-right { right: 0; }
  .resize-edge::after {
    content: '';
    width: 3px;
    height: 40%;
    min-height: 24px;
    max-height: 52px;
    border-radius: 9999px;
    background: var(--accent);
    opacity: 0;
    transform: scaleY(0.5);
    transition: opacity 150ms cubic-bezier(0.22, 1, 0.36, 1), transform 150ms cubic-bezier(0.22, 1, 0.36, 1), width 120ms ease;
  }
  .resize-edge:hover::after {
    opacity: 0.85;
    transform: scaleY(1);
  }
  .resize-edge.active::after {
    width: 4px;
    opacity: 1;
    transform: scaleY(1.1);
  }
  @keyframes card-enter {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.985);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }
  .card {
    display: flex;
    flex-direction: column;
    border-radius: 16px;
    border: 1px solid var(--border);
    background: var(--surface);
    overflow: hidden;
    animation: card-enter 160ms cubic-bezier(0.16, 1, 0.3, 1);
    transition: border-color 150ms ease;
  }
  .card:focus-within {
    border-color: color-mix(in srgb, var(--accent), var(--border) 55%);
  }
  body.dragging .card,
  body.resizing .card {
    border-color: color-mix(in srgb, var(--accent), var(--border) 40%);
  }
  .header {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 36px;
    padding: 0 8px 0 8px;
    border-bottom: 1px solid color-mix(in srgb, var(--border), transparent 40%);
    cursor: grab;
    user-select: none;
  }
  .grip {
    flex-shrink: 0;
    width: 16px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-tertiary);
    opacity: 0.65;
    cursor: grab;
    transition: opacity 130ms ease, color 130ms ease;
  }
  .header:hover .grip { opacity: 1; }
  .status-btn {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 4px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    text-align: left;
    outline: none;
    transition: background-color 130ms ease, color 130ms ease;
  }
  .status-btn:hover { background: var(--surface-hover); }
  .status-btn:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
  .status-icon {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    color: var(--text-tertiary);
  }
  .status-icon[data-tone="warning"] { color: var(--warning); }
  .status-icon[data-tone="error"] { color: var(--error); }
  .status-icon[data-tone="generating"] { color: var(--accent); }
  .spinner {
    width: 12px;
    height: 12px;
    border: 2px solid color-mix(in srgb, var(--accent), transparent 72%);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.75s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .status-text {
    flex: 1;
    min-width: 0;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status-text[data-tone="warning"] { color: var(--warning); font-weight: 600; }
  .status-text[data-tone="error"] { color: var(--error); }
  .chevron {
    flex-shrink: 0;
    color: inherit;
    display: inline-flex;
    transition: transform 140ms ease;
  }
  .chevron[data-snap="top"] {
    transform: rotate(180deg);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .icon-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    outline: none;
    transition: background-color 130ms ease, color 130ms ease, transform 110ms ease;
  }
  .icon-btn:hover { background: var(--surface-hover); color: var(--text-primary); }
  .icon-btn:active { transform: scale(0.92); }
  .icon-btn:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    padding: 8px 10px 10px 12px;
  }
  textarea {
    flex: 1;
    min-width: 0;
    min-height: 24px;
    max-height: 120px;
    margin: 0;
    padding: 4px 0 2px;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: 13.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    resize: none;
    outline: none;
    overflow-y: auto;
  }
  textarea::placeholder { color: var(--text-tertiary); }
  .send-btn {
    width: 30px;
    height: 30px;
    flex-shrink: 0;
    border: 0;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    background: var(--accent);
    color: #ffffff;
    outline: none;
    transition: background-color 140ms ease, opacity 120ms ease, transform 110ms ease;
  }
  .send-btn:hover:not(:disabled) {
    transform: scale(1.04);
  }
  .send-btn:active:not(:disabled) {
    transform: scale(0.92);
  }
  .send-btn:disabled {
    background: var(--disabled-bg);
    color: #ffffff;
    cursor: default;
  }
  .send-btn[data-mode="stop"] {
    background: var(--stop-bg);
    color: var(--surface);
  }
  .send-btn:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
  @media (prefers-reduced-motion: reduce) {
    .card { animation: none; transition: none; }
    .chevron, .resize-edge::after, .icon-btn, .status-btn, .send-btn, .grip { transition: none; }
  }
</style>
</head>
<body>
  <div id="resize-left" class="resize-edge resize-edge-left" data-testid="floating-chat-resize-left"></div>
  <div id="resize-right" class="resize-edge resize-edge-right" data-testid="floating-chat-resize-right"></div>
  <div id="card" class="card" data-testid="floating-chat-card">
    <div id="header" class="header" data-testid="floating-chat-drag-handle">
      <span class="grip" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>
      </span>
      <button id="expand-btn" type="button" class="status-btn" data-testid="floating-chat-expand">
        <span id="status-icon" class="status-icon"></span>
        <span id="status-text" class="status-text"></span>
      </button>
      <div class="actions">
        <button id="enlarge-btn" type="button" class="icon-btn" data-testid="floating-chat-enlarge">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4l4 0l0 4"/><path d="M14 10l6 -6"/><path d="M8 20l-4 0l0 -4"/><path d="M4 20l6 -6"/><path d="M16 20l4 0l0 -4"/><path d="M14 14l6 6"/><path d="M8 4l-4 0l0 4"/><path d="M4 4l6 6"/></svg>
        </button>
        <button id="split-btn" type="button" class="icon-btn" data-testid="floating-chat-split">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M12 4l0 16"/></svg>
        </button>
        <button id="toggle-btn" type="button" class="icon-btn" data-testid="floating-chat-toggle">
          <span id="chevron" class="chevron" data-snap="bottom">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6 -6l6 6"/></svg>
          </span>
        </button>
      </div>
    </div>
    <div class="composer">
      <textarea id="input" rows="1" data-testid="floating-chat-input"></textarea>
      <button id="send-btn" type="button" class="send-btn" data-testid="floating-chat-send"></button>
    </div>
  </div>
<script>
(() => {
  const CHAT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20l1.3 -3.9c-2.324 -3.437 -1.426 -7.872 2.1 -10.374c3.526 -2.501 8.59 -2.296 11.845 .48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235 -7.615 4.215 -11.574 2.293l-4.7 1"/></svg>';
  const ALERT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>';
  const SEND_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5l0 14"/><path d="M18 11l-6 -6"/><path d="M6 11l6 -6"/></svg>';
  const STOP_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>';

  const card = document.getElementById('card');
  const header = document.getElementById('header');
  const resizeLeft = document.getElementById('resize-left');
  const resizeRight = document.getElementById('resize-right');
  const expandBtn = document.getElementById('expand-btn');
  const toggleBtn = document.getElementById('toggle-btn');
  const enlargeBtn = document.getElementById('enlarge-btn');
  const splitBtn = document.getElementById('split-btn');
  const statusIcon = document.getElementById('status-icon');
  const statusText = document.getElementById('status-text');
  const chevron = document.getElementById('chevron');
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('send-btn');

  let state = {
    theme: 'light',
    accentColor: '#228be6',
    activity: 'idle',
    hasPendingAction: false,
    isGenerating: false,
    verticalSnap: 'bottom',
    statusText: '',
    placeholder: '',
    draft: '',
    labels: { expandPanel: '', enlargePanel: '', splitLayout: '', send: '', stop: '' }
  };
  let lastReportedHeight = 0;
  let suppressExpandClick = false;

  function emit(action) {
    window.floatingChat.sendAction(action).catch(() => undefined);
  }

  function interact(eventPayload) {
    window.floatingChat.interact(eventPayload).catch(() => undefined);
  }

  function syncHeight() {
    input.style.height = 'auto';
    input.style.height = Math.min(120, Math.max(24, input.scrollHeight)) + 'px';
    const next = Math.ceil(card.getBoundingClientRect().height) + ${FLOATING_CHAT_GUTTER * 2};
    if (next !== lastReportedHeight) {
      lastReportedHeight = next;
      window.floatingChat.resize(next).catch(() => undefined);
    }
  }

  function updateSendButton() {
    const hasText = input.value.trim().length > 0;
    const stopMode = state.isGenerating && !hasText;
    sendBtn.dataset.mode = stopMode ? 'stop' : 'send';
    sendBtn.innerHTML = stopMode ? STOP_SVG : SEND_SVG;
    sendBtn.disabled = !stopMode && !hasText;
    const label = stopMode ? state.labels.stop : state.labels.send;
    sendBtn.title = label;
    sendBtn.setAttribute('aria-label', label);
  }

  function applyState(next, restoreDraft) {
    state = next;
    document.documentElement.dataset.theme = next.theme === 'dark' ? 'dark' : 'light';
    if (next.accentColor) {
      document.documentElement.style.setProperty('--accent', next.accentColor);
    }
    const tone = next.hasPendingAction
      ? 'warning'
      : next.activity === 'generating'
        ? 'generating'
        : next.activity === 'failed'
          ? 'error'
          : 'idle';
    statusIcon.dataset.tone = tone;
    statusText.dataset.tone = tone;
    statusIcon.innerHTML =
      tone === 'generating' ? '<span class="spinner"></span>' : tone === 'idle' ? CHAT_SVG : ALERT_SVG;
    statusText.textContent = next.statusText;
    chevron.dataset.snap = next.verticalSnap === 'top' ? 'top' : 'bottom';
    expandBtn.title = next.labels.expandPanel;
    expandBtn.setAttribute('aria-label', next.labels.expandPanel);
    toggleBtn.title = next.labels.expandPanel;
    toggleBtn.setAttribute('aria-label', next.labels.expandPanel);
    enlargeBtn.title = next.labels.enlargePanel;
    enlargeBtn.setAttribute('aria-label', next.labels.enlargePanel);
    splitBtn.title = next.labels.splitLayout;
    splitBtn.setAttribute('aria-label', next.labels.splitLayout);
    input.placeholder = next.placeholder;
    if (input.value !== next.draft && (restoreDraft || document.activeElement !== input)) {
      input.value = next.draft;
    }
    updateSendButton();
    syncHeight();
  }

  function submitCurrent(action = 'send') {
    const text = input.value;
    if (!text.trim() && action !== 'steer') return;
    emit({ kind: 'submit', text, action });
  }

  header.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('.actions')) return;
    const startX = event.screenX;
    const startY = event.screenY;
    const pointerId = event.pointerId;
    let dragging = false;
    let lastDx = 0;
    let lastDy = 0;
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.screenX - startX;
      const dy = moveEvent.screenY - startY;
      lastDx = dx;
      lastDy = dy;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 5) return;
        dragging = true;
        try { header.setPointerCapture(pointerId); } catch {}
        document.body.classList.add('dragging');
        interact({ kind: 'drag-start' });
      }
      interact({ kind: 'drag-move', dx, dy });
    };
    const finish = (endEvent) => {
      if (endEvent && endEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (dragging) {
        try { header.releasePointerCapture(pointerId); } catch {}
        document.body.classList.remove('dragging');
        suppressExpandClick = true;
        setTimeout(() => { suppressExpandClick = false; }, 0);
        interact({ kind: 'drag-end', dx: lastDx, dy: lastDy });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  });

  function bindResizeHandle(element, edge) {
    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.screenX;
      const pointerId = event.pointerId;
      let lastDx = 0;
      element.classList.add('active');
      document.body.classList.add('resizing');
      try { element.setPointerCapture(pointerId); } catch {}
      interact({ kind: 'resize-start', edge });
      const onMove = (moveEvent) => {
        lastDx = moveEvent.screenX - startX;
        interact({ kind: 'resize-move', edge, dx: lastDx });
      };
      const finish = () => {
        element.removeEventListener('pointermove', onMove);
        element.removeEventListener('pointerup', finish);
        element.removeEventListener('pointercancel', finish);
        try { element.releasePointerCapture(pointerId); } catch {}
        element.classList.remove('active');
        document.body.classList.remove('resizing');
        interact({ kind: 'resize-end', edge, dx: lastDx });
      };
      element.addEventListener('pointermove', onMove);
      element.addEventListener('pointerup', finish);
      element.addEventListener('pointercancel', finish);
    });
    element.addEventListener('dblclick', () => {
      interact({ kind: 'resize-reset' });
    });
  }

  bindResizeHandle(resizeLeft, 'left');
  bindResizeHandle(resizeRight, 'right');

  expandBtn.addEventListener('click', () => {
    if (suppressExpandClick) return;
    emit({ kind: 'open-panel' });
  });
  toggleBtn.addEventListener('click', () => emit({ kind: 'open-panel' }));
  enlargeBtn.addEventListener('click', () => emit({ kind: 'open-expanded' }));
  splitBtn.addEventListener('click', () => emit({ kind: 'split-layout' }));
  sendBtn.addEventListener('click', () => {
    if (sendBtn.dataset.mode === 'stop') {
      emit({ kind: 'stop' });
      return;
    }
    submitCurrent();
  });
  input.addEventListener('input', () => {
    updateSendButton();
    syncHeight();
    emit({ kind: 'draft-change', text: input.value });
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || !state.shortcuts) return;
    const { keyCode, ctrlKey, shiftKey, altKey, metaKey } = event;
    const action = window.floatingChat.resolveEnterAction(
      { keyCode, ctrlKey, shiftKey, altKey, metaKey }, state.shortcuts, state.isGenerating
    );
    if (action) {
      event.preventDefault();
      submitCurrent(action);
    }
  });

  window.floatingChat.onState(applyState);
  syncHeight();
})();
</script>
</body>
</html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export class FloatingBrowserChatOverlay {
  private static isolatedSession: Session | null = null
  private view: WebContentsView | null = null
  private host: BrowserWindow | null = null
  private ready = false
  private visible = false
  private activeSessionId: string | null = null
  private pageBounds: BuiltInBrowserViewBounds | null = null
  private contentHeight = FLOATING_CHAT_MIN_HEIGHT
  private placement: BuiltInBrowserFloatingPlacement = { ...DEFAULT_PLACEMENT }
  private currentBounds: BuiltInBrowserViewBounds | null = null
  private interaction: { kind: 'drag' | 'resize'; anchor: BuiltInBrowserViewBounds } | null = null
  private snapTimer: ReturnType<typeof setTimeout> | null = null
  private lastPayload: BuiltInBrowserFloatingChatPayload | null = null

  constructor(private readonly owner: WebContents) {}

  get webContents(): WebContents | null {
    return this.visible && this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null
  }

  private static getSession(): Session {
    if (FloatingBrowserChatOverlay.isolatedSession) return FloatingBrowserChatOverlay.isolatedSession
    const isolated = session.fromPartition('chatbox-floating-chat-overlay', { cache: false })
    isolated.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith('data:') })
    })
    FloatingBrowserChatOverlay.isolatedSession = isolated
    return isolated
  }

  private cancelSnapAnimation(): void {
    if (this.snapTimer) {
      clearTimeout(this.snapTimer)
      this.snapTimer = null
    }
  }

  private setBounds(bounds: BuiltInBrowserViewBounds): void {
    this.currentBounds = bounds
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.setBounds(bounds)
    }
  }

  private animateToBounds(target: BuiltInBrowserViewBounds): void {
    this.cancelSnapAnimation()
    const start = this.currentBounds
    if (
      !start ||
      (start.x === target.x && start.y === target.y && start.width === target.width && start.height === target.height)
    ) {
      this.setBounds(target)
      return
    }
    const distance = Math.max(Math.hypot(target.x - start.x, target.y - start.y), Math.abs(target.width - start.width))
    const duration = clamp(Math.round(115 + distance * 0.14), SNAP_MIN_DURATION_MS, SNAP_MAX_DURATION_MS)
    const totalSteps = Math.max(6, Math.round(duration / SNAP_FRAME_MS))
    let step = 0
    const tick = () => {
      step += 1
      const progress = Math.min(1, step / totalSteps)
      const eased = 1 - (1 - progress) ** 4
      this.setBounds({
        x: Math.round(start.x + (target.x - start.x) * eased),
        y: Math.round(start.y + (target.y - start.y) * eased),
        width: Math.round(start.width + (target.width - start.width) * eased),
        height: Math.round(start.height + (target.height - start.height) * eased),
      })
      if (progress < 1 && this.visible && !this.interaction) {
        this.snapTimer = setTimeout(tick, SNAP_FRAME_MS)
      } else {
        this.snapTimer = null
      }
    }
    this.snapTimer = setTimeout(tick, SNAP_FRAME_MS)
  }

  private ensureView(host: BrowserWindow): WebContentsView {
    if (!this.view || this.view.webContents.isDestroyed()) {
      const view = new WebContentsView({
        webPreferences: {
          session: FloatingBrowserChatOverlay.getSession(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          preload: resolvePreloadPath(),
        },
      })
      view.setBackgroundColor('#00000000')
      view.setBorderRadius(16)
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      view.webContents.on('will-navigate', (event) => event.preventDefault())
      view.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown' || input.isAutoRepeat || this.webContents !== view.webContents) return
        const hasCommandModifier = process.platform === 'darwin' ? input.meta : input.control
        const isBackslash = input.code === 'Backslash' || input.key === '\\' || input.key === '|'
        if (!hasCommandModifier || !input.shift || input.alt || !isBackslash) return
        event.preventDefault()
        if (!this.owner.isDestroyed() && this.activeSessionId) {
          this.owner.send(BUILT_IN_BROWSER_CHANNELS.shortcut, {
            sessionId: this.activeSessionId,
            action: 'toggle-fullscreen',
          })
        }
      })
      view.webContents.on('did-finish-load', () => {
        if (this.view !== view) return
        this.ready = true
        this.pushPayload(true)
      })
      this.ready = false
      this.view = view
      void view.webContents.loadURL(buildOverlayHtml()).catch(() => undefined)
    }
    if (this.host !== host) {
      if (this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(this.view)
      this.host = host
      this.view.setVisible(false)
      host.contentView.addChildView(this.view)
    }
    return this.view
  }

  private pushPayload(restoreDraft = false): void {
    if (this.ready && this.lastPayload) {
      this.webContents?.send(BUILT_IN_BROWSER_CHANNELS.floatingChatState, this.lastPayload, restoreDraft)
    }
  }

  private applyBounds(): void {
    if (!this.pageBounds) return
    this.setBounds(computeFloatingChatBounds(this.pageBounds, this.contentHeight, this.placement))
  }

  update(host: BrowserWindow, sessionId: string, request: BuiltInBrowserFloatingChatRequest): void {
    if (!request.visible) {
      if (!this.activeSessionId || this.activeSessionId === sessionId) {
        this.hide()
      }
      return
    }
    if (this.activeSessionId && this.activeSessionId !== sessionId) this.dispose()
    const restoreDraft = !this.visible
    const view = this.ensureView(host)
    this.activeSessionId = sessionId
    this.pageBounds = request.bounds
    const { visible: _visible, bounds: _bounds, placement, ...payload } = request
    this.lastPayload = payload
    this.visible = true
    if (!this.interaction) {
      this.placement = placement
      if (!this.snapTimer) this.applyBounds()
    }
    this.pushPayload(restoreDraft)
    host.contentView.addChildView(view)
    view.setVisible(true)
  }

  resize(height: number): void {
    if (!Number.isFinite(height)) return
    this.contentHeight = height
    if (this.visible && !this.interaction && !this.snapTimer) this.applyBounds()
  }

  interact(event: BuiltInBrowserFloatingChatInteraction): void {
    if (!this.visible || !this.pageBounds) return
    if (event.kind === 'drag-start') {
      this.cancelSnapAnimation()
      const anchor =
        this.currentBounds ?? computeFloatingChatBounds(this.pageBounds, this.contentHeight, this.placement)
      this.interaction = { kind: 'drag', anchor }
      return
    }
    if (event.kind === 'drag-move') {
      if (this.interaction?.kind !== 'drag') return
      this.setBounds(computeDraggedFloatingBounds(this.pageBounds, this.interaction.anchor, event.dx, event.dy))
      return
    }
    if (event.kind === 'drag-end') {
      const anchor =
        this.interaction?.kind === 'drag'
          ? this.interaction.anchor
          : (this.currentBounds ?? computeFloatingChatBounds(this.pageBounds, this.contentHeight, this.placement))
      this.interaction = null
      const released = computeDraggedFloatingBounds(this.pageBounds, anchor, event.dx, event.dy)
      this.setBounds(released)
      const nextPlacement = snapDraggedFloatingPlacement(this.pageBounds, released, this.placement.customWidth)
      this.placement = nextPlacement
      if (this.lastPayload) {
        this.lastPayload = { ...this.lastPayload, verticalSnap: nextPlacement.verticalSnap }
        this.pushPayload()
      }
      const target = computeFloatingChatBounds(this.pageBounds, this.contentHeight, nextPlacement)
      this.animateToBounds(target)
      this.forwardAction({ kind: 'placement-change', placement: nextPlacement })
      return
    }
    if (event.kind === 'resize-start') {
      this.cancelSnapAnimation()
      const anchor =
        this.currentBounds ?? computeFloatingChatBounds(this.pageBounds, this.contentHeight, this.placement)
      this.interaction = { kind: 'resize', anchor }
      return
    }
    if (event.kind === 'resize-move') {
      if (this.interaction?.kind !== 'resize') return
      this.setBounds(computeResizedFloatingBounds(this.pageBounds, this.interaction.anchor, event.edge, event.dx))
      return
    }
    if (event.kind === 'resize-end') {
      const anchor =
        this.interaction?.kind === 'resize'
          ? this.interaction.anchor
          : (this.currentBounds ?? computeFloatingChatBounds(this.pageBounds, this.contentHeight, this.placement))
      this.interaction = null
      const resized = computeResizedFloatingBounds(this.pageBounds, anchor, event.edge, event.dx)
      this.setBounds(resized)
      if (resized.width === anchor.width) return
      const nextPlacement = placementFromResizedBounds(this.pageBounds, resized, this.placement.verticalSnap)
      this.placement = nextPlacement
      this.forwardAction({ kind: 'placement-change', placement: nextPlacement })
      return
    }
    if (event.kind === 'resize-reset') {
      this.cancelSnapAnimation()
      this.interaction = null
      const nextPlacement: BuiltInBrowserFloatingPlacement = { ...this.placement, customWidth: null }
      this.placement = nextPlacement
      this.animateToBounds(computeFloatingChatBounds(this.pageBounds, this.contentHeight, nextPlacement))
      this.forwardAction({ kind: 'placement-change', placement: nextPlacement })
    }
  }

  forwardAction(action: BuiltInBrowserFloatingChatAction): void {
    if (!this.activeSessionId || this.owner.isDestroyed()) return
    this.owner.send(BUILT_IN_BROWSER_CHANNELS.floatingChatAction, {
      sessionId: this.activeSessionId,
      action,
    })
  }

  raiseToTop(host: BrowserWindow): void {
    if (
      !this.visible ||
      !this.view ||
      this.view.webContents.isDestroyed() ||
      this.host !== host ||
      host.isDestroyed()
    ) {
      return
    }
    host.contentView.addChildView(this.view)
  }

  hide(): void {
    this.cancelSnapAnimation()
    this.interaction = null
    this.visible = false
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.setVisible(false)
    }
  }

  hideForSession(sessionId: string): void {
    if (this.activeSessionId === sessionId) this.dispose()
  }

  dispose(): void {
    this.cancelSnapAnimation()
    this.interaction = null
    this.visible = false
    this.ready = false
    this.activeSessionId = null
    this.lastPayload = null
    this.contentHeight = FLOATING_CHAT_MIN_HEIGHT
    const view = this.view
    const host = this.host
    this.view = null
    this.host = null
    if (host && view && !host.isDestroyed()) host.contentView.removeChildView(view)
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
  }
}
