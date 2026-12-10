# The field HUD contract

This is the layout and interaction contract for the battle screen's HUD. It is a
**contract, not a tutorial**: like `docs/COMBAT_LOOP.md` it exists so a future
change cannot quietly put a bar over the board again. The implementation lives in
`src/ui/App.tsx`, `src/ui/Tooltip.tsx`, `src/ui/TileCard.tsx`,
`src/ui/TempoTray.tsx` and `src/ui/styles.css`; the camera framing lives in
`src/render/scene.ts` / `src/render/tiles.ts`.

The `data-testid`s are the stable contract. Pixel positions are not.

---

## The four rules

1. **The field is not the HUD.** Nothing that is only a *readout* may take a
   click away from the battlefield. Readouts are `pointer-events: none`; only
   controls take presses.
2. **The camera frames the visible field.** The dock reports its height and the
   scene frames the board into the clear area above it (`Scene.setHudInset`), so
   the nearest ranks are never behind a bar. A view the player has panned or
   zoomed is theirs and is never re-framed.
3. **One surface per job, and none of them over the board.** Who is in focus on
   the left, what you can order in the middle, the ground under the cursor on the
   right, the Orders Tempo rail across the foot.
4. **A hint is a question, never a state.** Tooltips open on a resting pointer or
   on keyboard focus, a press pins one until it is dismissed, and nothing a
   player did earlier leaves a bubble hanging over the field.

## The dock

```
┌─ soldier ─┐ ┌──── readout ────┐ ┌─ terrain ─┐
│  card     │ │  field line     │ │  card     │
│           │ │  aim band       │ │           │
│           │ │  Orders band    │ │           │
└───────────┘ └─────────────────┘ └───────────┘
┌──────────── Orders Tempo rail ──────────────┐
```

- **Field line** — `hud-actor`, `hud-phase`, `hud-cursor`, `hud-tile`. Four
  things read at a glance. Everything else (move range, planned march, target
  reach, area, danger zone, elevation) is behind one **Field state** disclosure
  (`hud-more`) where each number carries its own one-line explanation
  (`hud-help-*`). The single `?` (`hud-help`) explains the line itself.
- **Orders band** (`action-menu`) — one order family at a time behind the family
  strip (T214), with End Turn always visible. Buttons use the light-on-dark
  palette: an order the soldier cannot afford is dimmed, never unreadable.
- **Aim band** (`aim-band`) — while `target`/`confirm` the band states what is
  being aimed and offers **Cancel** (`aim-cancel`, Esc) and **Confirm**
  (`aim-confirm`, Enter). Aiming hides the rail and the side cards: the tiles
  under the cursor belong to the player.
- **Side cards** — the soldier card (`unit-card`) and the terrain card
  (`tile-card`) are readouts docked at the edges, not panels floating over the
  map. Both are hidden below 900px, where a card *is* the field.
- **Orders Tempo rail** (`tempo-tray`) — one compact row of chips, each with the
  soldier's charge bar. The tray's own surface is click-through; only a chip
  takes a press.

## Pointer events

| Surface | Pointer events | Why |
| --- | --- | --- |
| `.field-dock` | none | the dock is layout, not a target |
| `.field-readout` | none (summary/`?` auto) | it is a readout |
| `.tempo-tray` | none (chips auto) | gaps between chips belong to the field |
| `.unit-card`, `.tile-card` | none | readouts |
| `.forecast` | none | it follows the aim |
| `.command-band` | auto | it is a control |
| `.tip__bubble` | none | a hint never blocks a click |

## Tooltips

- A **resting pointer** opens a hint after `POINTER_INTENT_DELAY_MS` (420ms);
  sweeping across a band opens nothing (T213).
- **Keyboard focus** opens at once — but only focus that came from the keyboard.
  Input modality is tracked, so focus left behind by a click never opens a bubble
  (T218).
- A **press pins** the hint; a second press, Escape, or a press anywhere else
  dismisses it (T218).
- Bubbles are measured and **clamped into the viewport** before they are shown,
  so a hint near an edge is never half off-screen. Bubbles do not scroll: keep
  hint copy short and put long reference text in a disclosure instead.

## Verifying a change

```bash
npm run test -- --run tests/unit/tiles.test.ts tests/unit/unitHud.test.ts
npm run test:e2e -- tests/e2e/input.spec.ts tests/e2e/tooltips.spec.ts \
  tests/e2e/targeting.spec.ts tests/e2e/tileInfo.spec.ts \
  tests/e2e/tempoTray.spec.ts tests/e2e/forecast.spec.ts
```
