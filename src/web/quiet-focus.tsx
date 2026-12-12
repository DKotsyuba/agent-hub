/** Programmatic focus moves (route changes, dialog returns) keep the focus ring but never pop a tooltip. */
import type { ComponentProps, FocusEvent } from 'react';
import { TooltipTrigger } from '../components/ui/tooltip';

/** Nesting depth of the focus moves the application, not the user, is performing right now. */
let programmatic = 0;

/** True while the page itself is moving focus; the browser focus event is dispatched synchronously inside that window. */
export function programmaticFocus() {
  return programmatic > 0;
}

/** Focuses an element on behalf of the page; a tooltip trigger on it stays closed, a hover or a Tab press opens it. */
export function quietFocus(element: HTMLElement | null | undefined, options?: FocusOptions) {
  if (!element) return;
  programmatic += 1;
  try { element.focus(options); } finally { programmatic -= 1; }
}

/**
 * `onCloseAutoFocus` of a dialog opened from a tooltip trigger. Radix returns focus to the trigger inside the same
 * synchronous dispatch, so a flag cleared in the next microtask covers exactly that focus move.
 */
export function quietReturnFocus() {
  programmatic += 1;
  queueMicrotask(() => { programmatic -= 1; });
}

/** Marks a trigger focus event as handled so Radix keeps the tooltip closed; Radix skips its open step for a default-prevented event. */
export function holdTooltipOnPageFocus(event: Pick<FocusEvent, 'preventDefault'>) {
  if (programmatic > 0) event.preventDefault();
}

/** Tooltip trigger for controls that route navigation or a dialog may focus: only a real pointer or keyboard focus opens it. */
export function QuietTooltipTrigger({ onFocus, ...props }: ComponentProps<typeof TooltipTrigger>) {
  return <TooltipTrigger {...props} onFocus={event => { onFocus?.(event); holdTooltipOnPageFocus(event); }} />;
}
