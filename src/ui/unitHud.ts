/**
 * Pure anchoring maths for the per-character battlefield HUD (T133).
 *
 * Mirrors FFT Blue's `BattleScene.showUnitInfo` placement (see
 * `docs/PEER_COMBAT_LESSONS.md` L16): the card sits to the right of a soldier's
 * projected screen position, flipping to the left when it would cross the
 * viewport's right margin, with every edge clamped so the card stays on screen.
 *
 * This module is deliberately **DOM-free and framework-free** (no React, no
 * Pixi, no canvas): it takes plain numbers in and returns plain numbers out, so
 * the placement is deterministic, unit-testable in Node, and reproducible frame
 * to frame as the camera pans/zooms and units move.
 */

/** A point in canvas/screen pixels. */
export interface ScreenPos {
  readonly x: number;
  readonly y: number;
}

/** The viewport (canvas) size in pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Reserved space along the viewport edges where HUD bars sit over the field. */
export interface HudInsets {
  /** Pixels of HUD along the top edge (e.g. the battle log). */
  readonly top?: number;
  /** Pixels of HUD along the bottom edge (the Orders band and tempo tray). */
  readonly bottom?: number;
}

/** The anchored card's size in pixels. */
export interface HudSize {
  readonly width: number;
  readonly height: number;
}

/** Which side of the soldier the card was placed on. */
export type HudSide = "left" | "right";

/** The card's top-left position and the side it was placed on. */
export interface HudAnchor {
  readonly left: number;
  readonly top: number;
  readonly side: HudSide;
}

/** Horizontal gap between the soldier and the card (FFT Blue uses 20). */
export const HUD_GAP = 20;
/** Minimum distance the card keeps from a viewport edge (FFT Blue uses 10). */
export const HUD_MARGIN = 10;

/** Clamp `value` into `[min, max]`, preferring `min` if the range is empty. */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * The part of the canvas a card may occupy once HUD bars are accounted for.
 *
 * The docked Orders band and the Orders Tempo tray sit **over** the bottom of
 * the canvas, so a card anchored to a soldier near that edge was painted (partly)
 * behind them — readable only through a bar and never clickable (T219/T220). A
 * caller that knows the reserved height passes it here, and `anchorFor` then
 * keeps the card in the clear part of the field, flipping it above the dock
 * instead of under it.
 *
 * The result is never smaller than {@link MIN_CARD_VIEWPORT_HEIGHT}, so a short
 * window still anchors somewhere sane instead of collapsing to zero.
 */
export function usableViewport(viewport: ViewportSize, insets: HudInsets = {}): ViewportSize {
  const top = Math.max(0, insets.top ?? 0);
  const bottom = Math.max(0, insets.bottom ?? 0);
  return {
    width: viewport.width,
    height: Math.max(MIN_CARD_VIEWPORT_HEIGHT, viewport.height - top - bottom),
  };
}

/** Floor for {@link usableViewport}'s height. */
export const MIN_CARD_VIEWPORT_HEIGHT = 120;

/**
 * Anchor a card of `size` beside the soldier at `screen` inside `viewport`.
 *
 * - **Horizontal**: prefer the soldier's right (`screen.x + HUD_GAP`); flip to
 *   the left when the card would cross the right margin, matching FFT Blue's
 *   `ix + w > width - 10 ? pos.x - w - 20 : pos.x + 20`.
 * - **Vertical**: centre the card on the soldier, then clamp.
 * - **Clamp**: both axes stay within
 *   `[HUD_MARGIN, viewport - size - HUD_MARGIN]`; when the viewport is smaller
 *   than the card the margin wins, so the card stays just inside the top/left
 *   edge rather than going negative.
 *
 * Pure and deterministic: identical inputs always yield the identical
 * `{ left, top, side }`.
 */
export function anchorFor(screen: ScreenPos, viewport: ViewportSize, size: HudSize): HudAnchor {
  const fitsRight = screen.x + HUD_GAP + size.width <= viewport.width - HUD_MARGIN;
  const side: HudSide = fitsRight ? "right" : "left";
  const rawLeft = fitsRight ? screen.x + HUD_GAP : screen.x - HUD_GAP - size.width;
  const rawTop = screen.y - size.height / 2;
  const maxLeft = Math.max(HUD_MARGIN, viewport.width - size.width - HUD_MARGIN);
  const maxTop = Math.max(HUD_MARGIN, viewport.height - size.height - HUD_MARGIN);
  return {
    left: clamp(rawLeft, HUD_MARGIN, maxLeft),
    top: clamp(rawTop, HUD_MARGIN, maxTop),
    side,
  };
}
