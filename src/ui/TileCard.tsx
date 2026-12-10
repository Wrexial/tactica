/**
 * Tile card (T145) — the anchored terrain inspector for the battlefield HUD.
 *
 * The player needs to read the ground before committing a march: what the
 * surface is called, how high it sits, how far it is above or below the soldier
 * in focus, what it costs to enter, whether it can be entered at all, and
 * whether it blocks sight or counts as water. This component is the DOM face of
 * the pure {@link tileInfoFor} projection.
 *
 * ## Placement (revised in T220)
 *
 * The card used to follow the cursor, which meant a 250×200px panel sat over the
 * middle of the board — on top of the very soldiers the player was inspecting
 * (T145). It is now **docked at the right edge of the field dock**, opposite the
 * soldier card and beside the Orders band: the same reasoning that moved the
 * unit card out of the map (T134). It stays `pointer-events: none`, and it is a
 * short card — name, three numbers, three flags, occupant — because the long
 * terrain description is already in the `hud-tile` readout.
 *
 * The cursor still marks the tile on the canvas, and the card and the readout
 * always describe the same tile, so nothing is lost by not chasing the pointer.
 *
 * ## Contract (`agents.md` §2, §7, §9)
 *
 * - **Presentation only.** Reads a {@link TileInfo} value; never mutates engine
 *   state and never advances the battle.
 * - **Deterministic.** The same tile and camera always paint the same card.
 * - **Keyed copy.** Every player-visible string goes through `t()` (T111/T116).
 */

import { useTranslation, type MessageKey } from "../i18n";
import type { TerrainCategory } from "../engine/terrain";
import { elevationDeltaText, type TileInfo } from "./tileInfo";

/** Catalog keys for the coarse terrain categories. */
const CATEGORY_KEYS: Readonly<Record<TerrainCategory, MessageKey>> = {
  open: "tile.category.open",
  rough: "tile.category.rough",
  built: "tile.category.built",
  water: "tile.category.water",
  fortification: "tile.category.fortification",
};

/** Props for {@link TileCard}. */
export interface TileCardProps {
  /** The tile to describe. */
  readonly info: TileInfo;
}

/** The docked terrain card. */
export function TileCard({ info }: TileCardProps) {
  const { t } = useTranslation();

  const delta = elevationDeltaText(info, t);

  return (
    <section
      className="tile-card"
      data-testid="tile-card"
      data-terrain={info.terrain}
      data-category={info.category}
      data-height={info.height}
      data-elevation-delta={info.elevationDelta ?? ""}
      data-passable={info.passable}
      data-blocks-sight={info.blocksSight}
      data-water={info.water}
      data-occupied={info.occupant !== null}
      aria-label={t("tile.label", {
        terrain: info.name,
        x: info.at.x,
        y: info.at.y,
      })}
    >
      <header className="tile-card__head">
        <strong className="tile-card__name" data-testid="tile-name">
          {info.name}
        </strong>
        <span className="tile-card__category">{t(CATEGORY_KEYS[info.category])}</span>
      </header>

      <dl className="tile-card__stats">
        <div>
          <dt>{t("tile.height")}</dt>
          <dd data-testid="tile-height">{info.height}</dd>
        </div>
        <div>
          <dt>{t("tile.delta")}</dt>
          <dd data-testid="tile-delta">{delta}</dd>
        </div>
        <div>
          <dt>{t("tile.moveCost")}</dt>
          <dd data-testid="tile-move-cost">
            {info.passable ? info.moveCost : t("tile.impassable")}
          </dd>
        </div>
      </dl>

      <p className="tile-card__flags">
        <span
          className={info.passable ? "tile-flag" : "tile-flag is-warning"}
          data-testid="tile-passable"
          data-flag={info.passable}
        >
          {info.passable ? t("tile.passable") : t("tile.blocked")}
        </span>
        <span
          className={info.blocksSight ? "tile-flag is-warning" : "tile-flag"}
          data-testid="tile-sight"
          data-flag={info.blocksSight}
        >
          {info.blocksSight ? t("tile.sightBlocked") : t("tile.sightClear")}
        </span>
        <span
          className={info.water ? "tile-flag is-warning" : "tile-flag"}
          data-testid="tile-water"
          data-flag={info.water}
        >
          {info.water ? t("tile.water") : t("tile.dry")}
        </span>
      </p>

      {info.occupant !== null && (
        <p className="tile-card__occupant" data-testid="tile-occupant">
          {t("tile.occupiedBy", { name: info.occupant.name })}
        </p>
      )}
    </section>
  );
}
