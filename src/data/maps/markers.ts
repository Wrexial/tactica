/**
 * Campaign Markers for the Theatre (T073/T198/T215, mapping §10).
 *
 * FFTA's world map is built from placeable **area tokens**; in the retheme a
 * **Campaign Marker** is the token that establishes a **region** on the Campaign
 * Map. The engine's marker value lives in `src/engine/campaignMap.ts` — this
 * module is the **content table** the campaign layer reads, and it is derived
 * from the authored **locations** (`./locations.ts`) rather than restating them.
 *
 * ## Why derived, not authored twice
 *
 * Before T215 the marker table was authored by hand inside `src/ui/CampaignMap.tsx`
 * and covered five regions (Sainte-Colombe, the Blackwood, the Crossroads, the
 * Coast Road, the Highlands) while the contract board posts work in seven
 * (`the-ridge` and `the-green-valley` are posted by *The Ridge Sweep* and
 * *Clear the Green Valley*). The two tables could drift because nothing compared
 * them, and a contract posted in an unplaced region has no march to offer — the
 * Mess shows a disabled posting with no way to reach it.
 *
 * So the region table is now **projected from the locations**: every region a
 * location establishes gets a marker, named and terraformed by that region's
 * canonical location ({@link regionLocation}). A contract can then only name a
 * region the theatre charts — `tests/unit/markers.test.ts` pins the invariant
 * against the **whole** authored contract list, so adding a contract in a new
 * region without a location fails the suite instead of stranding the player.
 *
 * ## Treasure depends on placement (mapping §10)
 *
 * FFTA's treasure hunts pay out according to where a token sits next to what.
 * {@link THEATRE_REGION_MARKERS} keeps that: each region's spoils are authored
 * here as `itemId` plus an optional `nearTerrain` that must be **cardinally
 * adjacent** for the rule to fire (`src/engine/campaignMap.ts`). The terrain is a
 * {@link TerrainKey} rather than an engine `TerrainType` because `src/data/`
 * never imports the engine (`src/data/README.md`); the campaign layer brands the
 * values, and the marker tests assert the projection is loss-free.
 *
 * Design contracts (`agents.md` §2, §3, §9):
 * - **Static data, no engine import.**
 * - **No placeholders.** Every marker is named by an authored location.
 * - **Deterministic.** The table is ordered by {@link theatreRegions}, so
 *   placement order never depends on object key order.
 */

import { theatreRegions, type RegionDef } from "./locations";
import type { TerrainKey } from "./schema";

/**
 * One authored treasure rule: an equipment id, how many copies a matching
 * neighbour yields, and the terrain a **cardinally adjacent** placed marker must
 * have for the rule to fire (`null` = always found).
 *
 * Structurally identical to the engine's `TreasureRuleInit`, but declared here so
 * the data layer stays free of engine imports; the campaign layer passes these
 * straight into `createCampaignMarker`, which validates them.
 */
export interface TreasureRuleData {
  /** Equipment id found by the hunt (a `EquipmentKey`). */
  readonly itemId: string;
  /** Copies per matching neighbour; defaults to 1 when omitted. */
  readonly count?: number;
  /** Terrain an adjacent marker must have, or `null` for always-found. */
  readonly nearTerrain?: TerrainKey | null;
}

/** One region's treasure rules, authored against its stable region id. */
interface RegionSpoils {
  readonly rules: readonly TreasureRuleData[];
}

/**
 * The spoils of each charted region, keyed by region id.
 *
 * A rule with no `nearTerrain` is always found; a rule with one fires only when
 * a cardinally adjacent placed marker has that terrain, so the *placement* of a
 * marker changes what its hunt pays (mapping §10). Every item id here is
 * validated by the content tests as authored equipment.
 */
const REGION_SPOILS: Readonly<Record<string, RegionSpoils>> = {
  "sainte-colombe": {
    rules: [{ itemId: "powder-flask" }, { itemId: "water-canteen", nearTerrain: "river" }],
  },
  blackwood: {
    rules: [
      { itemId: "water-canteen" },
      { itemId: "forester-bow", nearTerrain: "wood" },
      { itemId: "spyglass", nearTerrain: "hill" },
    ],
  },
  crossroads: {
    rules: [{ itemId: "cavalry-sabre" }, { itemId: "horse-pistol", nearTerrain: "village" }],
  },
  "the-coast-road": {
    rules: [{ itemId: "water-canteen" }, { itemId: "congreve-rocket", nearTerrain: "redoubt" }],
  },
  "the-highlands": {
    rules: [
      { itemId: "spyglass", nearTerrain: "wood" },
      { itemId: "six-pounder", nearTerrain: "hill", count: 2 },
    ],
  },
  "the-green-valley": {
    rules: [{ itemId: "powder-flask" }, { itemId: "light-carbine", nearTerrain: "village" }],
  },
  "the-ridge": {
    rules: [{ itemId: "spyglass" }, { itemId: "six-pounder", nearTerrain: "hill" }],
  },
};

/** The region's authored spoils, or none when it authors no hunt. */
function spoilsFor(region: RegionDef): readonly TreasureRuleData[] {
  return REGION_SPOILS[region.regionId]?.rules ?? [];
}

/**
 * One charted region as **content**: the region's stable id, its display name
 * and dominant terrain (both taken from the region's canonical location), its
 * authored treasure rules, and whether it is lawless ground.
 *
 * This is the data layer's own shape — a plain string `regionId` and terrain key,
 * no engine branded id and no engine `TerrainType` — because `src/data/` sits at
 * the bottom of the dependency graph (`src/data/README.md`). The campaign layer
 * (`src/app/campaignController.ts`) and the Campaign Map screen brand these into
 * a `CampaignMarkerInit` when they build a map, and the marker tests assert the
 * projection is loss-free.
 */
export interface TheatreRegionMarker {
  /** The stable region handle, shared with contracts and battle maps. */
  readonly regionId: string;
  /** Display name, from the region's canonical location. */
  readonly name: string;
  /** Dominant terrain, from the region's canonical location. */
  readonly terrain: TerrainKey;
  /** Authored spoils: always-found rules and adjacency rules (mapping §10). */
  readonly treasure: readonly TreasureRuleData[];
}

/** Project an authored region onto its charted marker. */
export function markerForRegion(region: RegionDef): TheatreRegionMarker {
  return {
    regionId: region.regionId,
    name: region.name,
    terrain: region.terrain,
    treasure: spoilsFor(region),
  };
}

/**
 * Every region the authored theatre charts, in canonical location order.
 *
 * The Campaign Map's palette and the campaign's opening theatre both read this,
 * so "which regions exist" has exactly one answer.
 */
export const THEATRE_REGION_MARKERS: readonly TheatreRegionMarker[] =
  theatreRegions().map(markerForRegion);

/** The charted marker for a region, or `undefined` when it is not authored. */
export function markerFor(regionId: string): TheatreRegionMarker | undefined {
  return THEATRE_REGION_MARKERS.find((marker) => marker.regionId === regionId);
}
