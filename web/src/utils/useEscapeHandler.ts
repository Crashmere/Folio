import { useEffect, useRef } from 'react';

type EscapeCallback = (e: KeyboardEvent) => boolean | void;

interface EscapeEntry {
  id: number;
  priority: number;
  handler: EscapeCallback;
}

const entries: EscapeEntry[] = [];
let nextId = 1;
let listenerAttached = false;

function dispatchEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.isComposing || e.keyCode === 229) return;

  // Yield to fullscreen ReaderView overlay (ReaderView owns its layered Escape stack)
  if (document.querySelector('.ab-reader-shell')) return;

  // When a native modal <dialog open> is open, only modal-level handlers (>= 50)
  // may run; otherwise yield so native dialog Escape/cancel does not leak through.
  const hasOpenDialog = Boolean(document.querySelector('dialog[open]'));
  const sorted = [...entries]
    .filter((entry) => !hasOpenDialog || entry.priority >= 50)
    .sort((a, b) => b.priority - a.priority || b.id - a.id);
  for (const entry of sorted) {
    const handled = entry.handler(e);
    if (handled !== false) {
      e.preventDefault();
      return;
    }
  }
}

function ensureListener() {
  if (listenerAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', dispatchEscape);
  listenerAttached = true;
}

function maybeCleanupListener() {
  if (!listenerAttached || entries.length > 0 || typeof window === 'undefined') return;
  window.removeEventListener('keydown', dispatchEscape);
  listenerAttached = false;
}

/**
 * Registers an Escape-key back/dismiss handler in a deterministic priority stack.
 * Higher priority runs first (e.g. modal dialog = 60, inline edit = 40, sub-panel = 30,
 * search focus = 25, detail page = 20, sub-filter = 15, trash = 10).
 * Return `false` from `handler` to let lower-priority handlers run.
 */
export function useEscapeHandler(
  handler: EscapeCallback,
  enabled: boolean,
  priority = 20
): void {
  const handlerRef = useRef<EscapeCallback>(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    ensureListener();
    const id = nextId++;
    const entry: EscapeEntry = {
      id,
      priority,
      handler: (e) => handlerRef.current(e),
    };
    entries.push(entry);
    return () => {
      const idx = entries.indexOf(entry);
      if (idx >= 0) entries.splice(idx, 1);
      maybeCleanupListener();
    };
  }, [enabled, priority]);
}
