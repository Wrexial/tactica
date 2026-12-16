/**
 * Locations of the Theatre (T074, mapping §10).
 *
 * A **Location** is a named place a detachment action is fought at and the
 * fiction around a region on the Campaign Map (T073). FFTA's world map is built
 * from placeable **area tokens**; in the retheme those tokens establish
 * **regions**, and each region's named places anchor the authored **battle
 * maps** (`./battleMaps.ts`). A location may host several maps — a picket
 * action and a camp assault in the same wood — which is why it carries a
 * `battleMapIds` list rather than a single map.
 *
 * ## Ties to the rest of the campaign
 *
 * - `regionId` is the same stable handle the campaign map (`T073`) and the
 *   contract board (`T070`, `src/data/contracts.ts`) already use
 *   (`sainte-colombe`, `blackwood`, ...). The map tests assert every battle
 *   map's `locationId` and every location's `battleMapIds` resolve, so this
 *   table and `./battleMaps.ts` cannot drift apart.
 * - `isNoMansLand` marks a lawless region (FFTA **Jagd**, mapping §9): no
 *   Provost Marshal, no Articles, no Honour, and losses are permanent
 *   (T065). The highland pass is the first of these.
 * - `chapter` gates a location to a story beat (T077); omitted means it is
 *   open from the start of the campaign.
 *
 * ## Ids vs. names
 *
 * As everywhere in `src/data/`, the **id is a stable mechanical handle**
 * (`sainte-colombe`, `the-highlands`) while the display fields carry the
 * fiction. Ids never contain a period proper noun the engine would have to
 * know about.
 *
 * Design contracts (`agents.md` §2, §3, §9; `src/data/README.md`):
 * - **Static data, no engine import.**
 * - **Validated at load.** Every entry is parsed with {@link LocationDefSchema},
 *   so a mistyped terrain or a missing region fails loudly at module load.
 * - **No placeholders.** Every location carries an authored Napoleonic `name`,
 *   `description` and `flavour` (mapping §14, D6/D8).
 */

import type { z } from "zod";

import { LocationDefSchema, type LocationDef, type TerrainKey } from "./schema";

/* --------------------------------------------------------------------------
 * The table
 * ------------------------------------------------------------------------ */

/**
 * The canonical location ids in authoring order. Typed as a tuple so the
 * compiler rejects a missing key in {@link LOCATION_DATA}.
 */
export const LOCATION_KEYS = [
  "sainte-colombe",
  "blackwood",
  "the-crossroads",
  "the-coast-road",
  "the-highlands",
  "the-farmhouse",
  "the-redoubt",
  "the-orchard",
  "the-duelling-ground",
  "the-green-valley",
  "the-pay-chest-road",
  "the-ridge",
  "the-millford",
  "the-sunken-lane",
  "the-churchyard",
  "the-billet",
] as const;

/** The stable id of every authored location. */
export type LocationKey = (typeof LOCATION_KEYS)[number];

/** The schema's *input* type: defaulted fields may be omitted when authoring. */
type LocationInput = z.input<typeof LocationDefSchema>;

/** A single location as authored, before {@link LocationDefSchema} stamps its id on. */
export type LocationData = Omit<LocationInput, "id">;

/**
 * Unparsed location data, keyed by the stable id. `satisfies` enforces that
 * every {@link LocationKey} is authored.
 */
const LOCATION_DATA = {
  "sainte-colombe": {
    name: "Sainte-Colombe",
    description:
      "A stone bridge over the river at the village of Sainte-Colombe, the only crossing for a day's march.",
    flavour: "Whoever holds the bridge holds the road, and today the road is worth a battalion.",
    regionId: "sainte-colombe",
    terrain: "bridge",
    battleMapIds: ["sainte-colombe-bridge"],
    chapter: 1,
  },
  blackwood: {
    name: "The Blackwood",
    description:
      "Dense forest broken by charcoal clearings and hidden tracks, shelter for irregular bands.",
    flavour: "You cannot shell a forest into submission; someone has to walk it.",
    regionId: "blackwood",
    terrain: "wood",
    battleMapIds: ["blackwood-picket", "guerrilla-camp"],
    chapter: 2,
  },
  "the-crossroads": {
    name: "The Crossroads",
    description:
      "Where three post roads meet, a bare and windswept junction worth more than the fields around it.",
    flavour: "No war is so bitter as the one between two men who both need the same purse.",
    regionId: "crossroads",
    terrain: "road",
    battleMapIds: ["crossroads-skirmish", "crossroads-barricade"],
  },
  "the-coast-road": {
    name: "The Coast Road",
    description:
      "A turnpike running behind the dunes, flanked by salt marsh and watched by convoys and raiders alike.",
    flavour: "The road is the region. Hold the road and the rest follows.",
    regionId: "the-coast-road",
    terrain: "road",
    battleMapIds: ["coast-road-ambush"],
  },
  "the-highlands": {
    name: "The Highlands",
    description:
      "A stony pass through bare hills, beyond the reach of any Provost Marshal or standing order.",
    flavour: "The highlands do not belong to any army; that is precisely the problem.",
    regionId: "the-highlands",
    terrain: "hill",
    battleMapIds: ["highland-pass"],
    isNoMansLand: true,
    chapter: 5,
  },
  "the-farmhouse": {
    name: "The Farmhouse",
    description:
      "A stout stone farm at the edge of the Blackwood, its yard walled and its gate the only way in.",
    flavour: "A farm is a fortress to anyone with nowhere left to run.",
    regionId: "blackwood",
    terrain: "village",
    battleMapIds: ["farmhouse-assault"],
    chapter: 3,
  },
  "the-redoubt": {
    name: "The Redoubt",
    description: "An earthwork crown on a bare rise, thrown up to cover the Sainte-Colombe road.",
    flavour: "Earth and timber, and a battery behind them: the cheapest army ever raised.",
    regionId: "sainte-colombe",
    terrain: "redoubt",
    battleMapIds: ["redoubt-stand"],
    chapter: 4,
  },
  "the-orchard": {
    name: "The Orchard",
    description:
      "Old fruit trees in ordered rows, their lanes open ground and their branches good cover for skirmishers.",
    flavour: "An orchard is a gentleman's field and a skirmisher's dream.",
    regionId: "crossroads",
    terrain: "wood",
    battleMapIds: ["orchard-skirmish"],
  },
  "the-duelling-ground": {
    name: "The Duelling Ground",
    description:
      "A misty meadow beyond the Crossroads where officers settle affairs of honour at first light.",
    flavour: "No seconds, no surgeon worth the name, and the whole company watching.",
    regionId: "crossroads",
    terrain: "field",
    battleMapIds: ["duel-at-dawn"],
  },
  "the-green-valley": {
    name: "The Green Valley",
    description:
      "Wide fields and a tithe barn, rich enough to feed a column and open enough to be a trap.",
    flavour: "The valley has fed this war for three years and is beginning to notice.",
    regionId: "the-green-valley",
    terrain: "field",
    battleMapIds: ["green-valley-forage"],
  },
  "the-pay-chest-road": {
    name: "The Pay Chest Road",
    description:
      "The coast turnpike between the dunes and the salt marsh, the only road a strongbox can travel.",
    flavour: "Every highwayman in the theatre knows what a pay wagon sounds like.",
    regionId: "the-coast-road",
    terrain: "road",
    battleMapIds: ["pay-chest-escort"],
  },
  "the-ridge": {
    name: "The Ridge",
    description:
      "A long bare height above the valley, swept by wind and worth more than the ground it overlooks.",
    flavour: "From the crest you can count their campfires. They can count yours.",
    regionId: "the-ridge",
    terrain: "hill",
    battleMapIds: ["ridge-reconnaissance"],
  },
  "the-sunken-lane": {
    name: "The Sunken Lane",
    description:
      "A lane worn deep between high banks, running from the crossroads to an old mill; its floor is hidden from the fields on either side.",
    flavour:
      "A sunken lane is a trench that nature dug, and every army in Europe has learned to dread the man who holds one.",
    regionId: "crossroads",
    terrain: "road",
    battleMapIds: ["sunken-lane"],
    chapter: 7,
  },
  "the-churchyard": {
    name: "The Churchyard",
    description:
      "A walled churchyard on a bare hill above the crossroads, its stone the only cover for a mile and its gate the only way in for a cart.",
    flavour:
      "The church is the only stone for a mile, and every man on the hill knows what that makes it.",
    regionId: "crossroads",
    terrain: "village",
    battleMapIds: ["churchyard-stand"],
    chapter: 8,
  },
  "the-billet": {
    name: "The Billet Village",
    description:
      "A straggling village of raised houses over a flat main street, chosen by the enemy staff for its one walled compound and its one gate.",
    flavour:
      "Every campaign ends in a room somewhere: a table, a map, and a man who has run out of couriers.",
    regionId: "crossroads",
    terrain: "village",
    battleMapIds: ["headquarters-raid"],
    chapter: 9,
  },
  "the-millford": {
    name: "The Millford",
    description:
      "A drowned ford and one stone bridge beside an old mill, the only crossing for ten miles.",
    flavour: "Burn the mill and the crossing means nothing; hold it, and the road is yours.",
    regionId: "sainte-colombe",
    terrain: "bridge",
    battleMapIds: ["millford-crossing"],
  },
} satisfies Record<LocationKey, LocationData>;

/**
 * Every location, keyed by the stable id and validated at module load. Read
 * this instead of branching on location ids anywhere in the engine.
 */
export const LOCATIONS: Record<LocationKey, LocationDef> = Object.fromEntries(
  Object.entries(LOCATION_DATA).map(([id, def]) => [id, LocationDefSchema.parse({ id, ...def })]),
) as Record<LocationKey, LocationDef>;

/** The locations in their canonical authoring order ({@link LOCATION_KEYS}). */
export const LOCATION_LIST: readonly LocationDef[] = LOCATION_KEYS.map((id) => LOCATIONS[id]);

/* --------------------------------------------------------------------------
 * Lookups
 * ------------------------------------------------------------------------ */

/** Runtime guard: `true` when `value` is a canonical location key. */
export function isLocationKey(value: unknown): value is LocationKey {
  return typeof value === "string" && (LOCATION_KEYS as readonly string[]).includes(value);
}

/** Look up a location by its canonical key. Throws on an unknown key. */
export function getLocation(id: LocationKey): LocationDef {
  const location = LOCATIONS[id];
  if (location === undefined) {
    throw new RangeError(`unknown location: ${String(id)}`);
  }
  return location;
}

/** Every location that establishes `regionId`, in canonical order. */
export function locationsForRegion(regionId: string): readonly LocationDef[] {
  return LOCATION_LIST.filter((location) => location.regionId === regionId);
}

/**
 * The location that **names** a region on the Campaign Map, or `undefined` when
 * the region is not part of the authored theatre.
 *
 * A region is a campaign-map node; a location is a place in it, and several
 * locations share one region (`the-pay-chest-road` and `the-coast-road` are both
 * `the-coast-road`). The marker for a region therefore takes the **first**
 * location authored for it, in {@link LOCATION_KEYS} order, which is the
 * canonical name and terrain for that ground.
 *
 * This is the single lookup the Campaign Map's marker table uses, so a region can
 * never be posted by a contract (`ContractDef.regionId`) or fought over by a
 * battle map (`LocationDef.regionId`) without there being a place to march to.
 *
 * ```ts
 * regionLocation("the-ridge")?.name;   // "The Ridge"
 * regionLocation("koringwood");        // undefined — not authored
 * ```
 */
export function regionLocation(regionId: string): LocationDef | undefined {
  return LOCATION_LIST.find((location) => location.regionId === regionId);
}

/**
 * Every distinct region the authored theatre establishes, in canonical order of
 * its first location. This is the set a Campaign Marker table must cover.
 */
export function theatreRegions(): readonly RegionDef[] {
  const seen = new Set<string>();
  const regions: RegionDef[] = [];
  for (const location of LOCATION_LIST) {
    if (seen.has(location.regionId)) continue;
    seen.add(location.regionId);
    regions.push({
      regionId: location.regionId,
      name: location.name,
      terrain: location.terrain,
      isNoMansLand: location.isNoMansLand,
    });
  }
  return regions;
}

/**
 * The campaign-map shape of one region: the stable id, the name and terrain of
 * its canonical location, and whether it is lawless ground (mapping §9).
 *
 * A region carries **no engine marker** — `src/data/` is the bottom of the
 * dependency graph — so this is a plain authored value the campaign layer turns
 * into a placed {@link import("../../engine/campaignMap").CampaignMarker}.
 */
export interface RegionDef {
  /** The stable region handle (`the-ridge`), shared with contracts and maps. */
  readonly regionId: string;
  /** Display name, from the region's canonical location. */
  readonly name: string;
  /** Dominant terrain, from the region's canonical location. */
  readonly terrain: TerrainKey;
  /** `true` on lawless ground (FFTA Jagd): no Provost, no Articles (T065). */
  readonly isNoMansLand: boolean;
}

/** The locations the story has unlocked at `chapter` (T077). */
export function locationsForChapter(chapter: number): readonly LocationDef[] {
  if (!Number.isInteger(chapter) || chapter < 0) {
    throw new RangeError(
      `story chapter must be a non-negative integer, received ${String(chapter)}`,
    );
  }
  return LOCATION_LIST.filter(
    (location) => location.chapter === undefined || location.chapter <= chapter,
  );
}
