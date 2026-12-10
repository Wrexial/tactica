/**
 * Tooltip / InfoTip — small, accessible "what does this do?" bubbles.
 *
 * The Field is dense with numbers a new player has no way to read: move range,
 * danger zone, Élan cost, charge time. The content already exists as data (the
 * `AbilityDef` descriptions, the engine's stat blocks, the i18n catalog); this
 * module is the thin presentation layer that reveals it on hover or keyboard
 * focus, so nothing needs a manual.
 *
 * ```tsx
 * <Tooltip side="left" label={<AbilityInfo abilityId={id} spec={spec} />}>
 *   <button …>{name}</button>
 * </Tooltip>
 *
 * <dt>{t("hud.phase")} <InfoTip title={t("tip.moreInfo")} label={t("hud.help.phase")} /></dt>
 * ```
 *
 * ## Why a portal
 *
 * The HUD scrolls (`overflow-y: auto`), which clips any bubble drawn beside it.
 * So the bubble is rendered into `document.body` and positioned with `fixed`
 * coordinates measured from the trigger — it can never be cut off by an
 * ancestor's overflow. The trigger keeps `aria-describedby` pointing at the
 * portalled bubble, so assistive tech reads the same text a sighted player sees.
 *
 * ## Contract (`agents.md` §2, §7, §9)
 *
 * - **Presentation only.** No rules; it reads only the `label`/`children` handed
 *   in and the trigger's own geometry.
 * - **Deterministic.** No clock, no randomness. Visibility is a single boolean.
 */

import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

/** Which way a bubble opens from its trigger. */
export type TooltipSide = "top" | "bottom" | "left" | "right";

/** A resolved fixed-position placement for a bubble. */
interface Placement {
  readonly top: number;
  readonly left: number;
}

/** Pixels between the trigger and its bubble. */
const GAP = 8;

/**
 * How long a **pointer** must rest on a trigger before its bubble opens.
 *
 * The Orders band holds a dozen triggers, so showing on `pointerenter` meant
 * sweeping across it to reach End Turn sprayed bubbles over the battlefield
 * (T213). A resting pointer is a question; a passing one is not. Keyboard focus
 * deliberately skips the delay — focus is already a deliberate act.
 */
export const POINTER_INTENT_DELAY_MS = 420;

/** Smallest gap a bubble keeps from the viewport edge, in pixels. */
const VIEWPORT_MARGIN = 8;

/**
 * Place a bubble of a **known** size beside its trigger, clamped into the
 * viewport.
 *
 * The bubble is measured first and positioned from that measurement rather than
 * from a CSS transform: a glossary or a rich ability card can be far taller than
 * the space above its trigger, and a transform-based placement pushed it off the
 * top of the screen where half the text was unreachable (T220). Clamping both
 * axes keeps every bubble whole and on screen, whichever side it opens from.
 */
function place(
  rect: DOMRect,
  side: TooltipSide,
  size: { readonly width: number; readonly height: number },
): { readonly top: number; readonly left: number } {
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;

  let left: number;
  let top: number;
  switch (side) {
    case "left":
      left = rect.left - GAP - size.width;
      top = rect.top + rect.height / 2 - size.height / 2;
      break;
    case "right":
      left = rect.right + GAP;
      top = rect.top + rect.height / 2 - size.height / 2;
      break;
    case "bottom":
      left = rect.left + rect.width / 2 - size.width / 2;
      top = rect.bottom + GAP;
      break;
    case "top":
    default:
      left = rect.left + rect.width / 2 - size.width / 2;
      top = rect.top - GAP - size.height;
      break;
  }

  return {
    left: clamp(left, VIEWPORT_MARGIN, viewportWidth - size.width - VIEWPORT_MARGIN),
    top: clamp(top, VIEWPORT_MARGIN, viewportHeight - size.height - VIEWPORT_MARGIN),
  };
}

/** Clamp `value` into `[min, max]`, preferring `min` when the range is empty. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Whether the player's **last** input was a pointer.
 *
 * The difference between "the player rested a mouse on this" and "the player is
 * driving with the keyboard" decides whether focus should open a bubble. A real
 * click leaves focus on the trigger too, so opening on *any* focus left a bubble
 * hanging over the field after every press (T218) — the tooltip looked
 * permanently on. Tracking the input modality is the honest signal: focus is
 * deliberate when it comes from a key, and incidental when it follows a click.
 *
 * Bound once, in capture phase, so it always runs before a trigger's handlers.
 */
let lastInputWasPointer = false;
let modalityBound = false;

function bindInputModality(): void {
  if (modalityBound || typeof document === "undefined") return;
  modalityBound = true;
  document.addEventListener(
    "pointerdown",
    () => {
      lastInputWasPointer = true;
    },
    true,
  );
  document.addEventListener(
    "keydown",
    () => {
      lastInputWasPointer = false;
    },
    true,
  );
}

/** Shared open/close + placement state for a trigger element. */
function useTooltipAnchor() {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<{ readonly rect: DOMRect } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * A **pinned** bubble was opened by a press and stays until the player
   * dismisses it (press again, Escape, or a press anywhere else). An unpinned one
   * is a peek: it belongs to the pointer or the key that opened it and closes
   * when that leaves.
   */
  const pinnedRef = useRef(false);

  useEffect(() => {
    bindInputModality();
  }, []);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** Open the bubble now, measuring the trigger afresh. */
  const showNow = useCallback((): void => {
    const el = anchorRef.current;
    if (el === null) return;
    setAnchor({ rect: el.getBoundingClientRect() });
  }, []);

  /** Drop any pending intent and close the bubble at once. */
  const hide = useCallback((): void => {
    clearTimer();
    setAnchor(null);
  }, [clearTimer]);

  /** Close and unpin (Escape, a press elsewhere, a second press on the trigger). */
  const dismiss = useCallback((): void => {
    pinnedRef.current = false;
    hide();
  }, [hide]);

  /**
   * Pointer entry **arms** the bubble rather than opening it: a resting pointer
   * opens it after {@link POINTER_INTENT_DELAY_MS}, a passing one cancels on
   * leave (T213). A pinned bubble ignores both.
   */
  const onPointerEnter = useCallback((): void => {
    if (pinnedRef.current) return;
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      showNow();
    }, POINTER_INTENT_DELAY_MS);
  }, [clearTimer, showNow]);

  const onPointerLeave = useCallback((): void => {
    if (pinnedRef.current) return;
    hide();
  }, [hide]);

  /**
   * A **press toggles**. One press pins the bubble open so a dense card can be
   * read without holding the pointer still; a second press closes it. This is
   * also the only thing a pointer-click does — it never leaves a bubble behind
   * after the player has moved on.
   */
  const onPress = useCallback((): void => {
    clearTimer();
    if (pinnedRef.current) {
      dismiss();
      return;
    }
    pinnedRef.current = true;
    showNow();
  }, [clearTimer, dismiss, showNow]);

  /** Keyboard focus opens at once — but only focus that came from the keyboard. */
  const onFocus = useCallback((): void => {
    if (lastInputWasPointer) return;
    showNow();
  }, [showNow]);

  const onBlur = useCallback((): void => {
    if (pinnedRef.current) return;
    hide();
  }, [hide]);

  // A pinned bubble is dismissed by Escape and by a press anywhere else. Bound
  // only while open, so a closed trigger costs nothing.
  const open = anchor !== null;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") dismiss();
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (anchorRef.current?.contains(target) === true) return;
      if (target.closest('[data-tooltip-bubble="true"]') !== null) return;
      dismiss();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, dismiss]);

  // A trigger that unmounts mid-intent must not fire into a dead component.
  useEffect(() => () => clearTimer(), [clearTimer]);

  const handlers = {
    onPointerEnter,
    onPointerLeave,
    onClick: onPress,
    onFocus,
    onBlur,
  } satisfies {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onClick: () => void;
    onFocus: () => void;
    onBlur: () => void;
  };

  return { anchorRef, anchor, open, handlers };
}

/**
 * The portalled bubble: render, measure, then place — clamped into the viewport.
 *
 * It is rendered invisible for the first frame so nothing flashes at a wrong
 * position, then positioned from its real size. A bubble that changes content
 * while open (a different soldier's stat line) re-measures on the new label.
 */
function Bubble({
  id,
  label,
  rect,
  side,
  testId,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly rect: DOMRect;
  readonly side: TooltipSide;
  readonly testId?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    setPlacement(place(rect, side, { width: el.offsetWidth, height: el.offsetHeight }));
  }, [rect, side, label]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <span
      ref={ref}
      className="tip__bubble"
      role="tooltip"
      id={id}
      data-testid={testId}
      data-tooltip-bubble="true"
      style={{
        ...(placement ?? { top: 0, left: 0 }),
        visibility: placement === null ? "hidden" : "visible",
      }}
    >
      {label}
    </span>,
    document.body,
  );
}

/** Props for {@link Tooltip}. */
export interface TooltipProps {
  /** Bubble content (plain text or a rich `tip__content` block). */
  readonly label: ReactNode;
  /** Preferred opening direction. Defaults to `"top"`. */
  readonly side?: TooltipSide;
  /** Optional `data-testid` for the bubble (tests only). */
  readonly bubbleTestId?: string;
  /** The single trigger element the bubble describes. */
  readonly children: ReactNode;
}

/**
 * Wrap a trigger with a hover/focus tooltip. The trigger receives
 * `aria-describedby` pointing at the bubble, so the description is available to
 * assistive tech as well as on hover.
 */
export function Tooltip({ label, side = "top", bubbleTestId, children }: TooltipProps) {
  const id = useId();
  const { anchorRef, anchor, handlers } = useTooltipAnchor();
  const described = isValidElement(children)
    ? cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, {
        "aria-describedby": id,
      })
    : children;

  return (
    <>
      <span className="tip" ref={anchorRef} {...handlers}>
        {described}
      </span>
      {anchor !== null && (
        <Bubble id={id} label={label} rect={anchor.rect} side={side} testId={bubbleTestId} />
      )}
    </>
  );
}

/** Props for {@link InfoTip}. */
export interface InfoTipProps {
  /** Bubble content. */
  readonly label: ReactNode;
  /** Accessible name for the `?` trigger (e.g. "More information"). */
  readonly title: string;
  /** Preferred opening direction. Defaults to `"top"`. */
  readonly side?: TooltipSide;
  /** Optional `data-testid`; the bubble gets `-bubble` appended. */
  readonly testId?: string;
}

/**
 * A small, focusable `?` marker beside a label, revealing `label` on hover or
 * focus. Use it for a term whose meaning is not obvious from the term alone.
 */
export function InfoTip({ label, title, side = "top", testId }: InfoTipProps) {
  const id = useId();
  const { anchorRef, anchor, open, handlers } = useTooltipAnchor();

  return (
    <>
      <span className="tip tip--info" ref={anchorRef} {...handlers}>
        <button
          type="button"
          className="tip__trigger"
          aria-label={title}
          aria-describedby={id}
          aria-expanded={open}
          data-testid={testId}
        >
          ?
        </button>
      </span>
      {anchor !== null && (
        <Bubble
          id={id}
          label={label}
          rect={anchor.rect}
          side={side}
          testId={testId === undefined ? undefined : `${testId}-bubble`}
        />
      )}
    </>
  );
}
