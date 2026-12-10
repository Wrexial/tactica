/**
 * Campaign markers (T215) — the theatre must chart every region the war is
 * fought in.
 *
 * A **region** is a campaign-map node: a contract is posted in one
 * (`ContractDef.regionId`), a battle map is fought in one
 * (`LocationDef.regionId`), and the company can only accept a posting whose
 * region it is **standing in** (`isInRegion`, T204). So a region is only
 * reachable if it is **charted** — one placed marker on the Campaign Map — and
 * marching is the only way to get there.
 *
 * Those three tables used to be maintained separately: the marker table was
 * hand-authored inside `src/ui/CampaignMap.tsx` and covered five regions, while
 * the contract board posted work in seven. Nothing compared them, so
 * *Sweep the Ridge* and *Clear the Green Valley* offered a march to a region the
 * map did not have, and `travelCompany` threw
 * `region … is not on the campaign map` — a dead posting with no way to reach it.
 *
 * T215 derives the marker table from the locations (`regionLocation` /
 * `theatreRegions`), and this spec is the invariant that keeps it honest: it
 * checks the **whole** authored contract list, not a hand-picked board, so a new
 * contract in an uncharted region fails here instead of stranding the player.
 */

import { describe, expect, it } from "vitest";

import {
  chartRegion,
  createCampaignState,
  createDemoCampaign,
  marchToRegion,
} from "../../src/app/campaignController";
import { CONTRACT_LIST } from "../../src/data/contracts";
import { EQUIPMENT_KEYS } from "../../src/data/equipment";
import {
  THEATRE_REGION_MARKERS,
  markerFor,
  regionLocation,
  theatreRegions,
} from "../../src/data/maps";
import { placementForRegion } from "../../src/engine/campaignMap";
import { asRegionId } from "../../src/engine/ids";

/* --------------------------------------------------------------------------
 * Fixtures
 * ------------------------------------------------------------------------ */

/** Every region any authored contract is posted in, deduplicated and sorted. */
function contractRegions(): readonly string[] {
  const seen = new Set<string>();
  for (const contract of CONTRACT_LIST) {
    if (contract.regionId !== undefined) seen.add(contract.regionId);
  }
  return [...seen].sort();
}

/* --------------------------------------------------------------------------
 * The invariant
 * ------------------------------------------------------------------------ */

describe("campaign markers — every posted region is charted (T215)", () => {
  it("charts every region a contract is posted in", () => {
    const charted = new Set(THEATRE_REGION_MARKERS.map((marker) => marker.regionId));
    const missing = contractRegions().filter((regionId) => !charted.has(regionId));
    expect(missing, "a posting in an uncharted region cannot be marched to").toEqual([]);
  });

  it("names every region from an authored location", () => {
    for (const marker of THEATRE_REGION_MARKERS) {
      const location = regionLocation(marker.regionId);
      expect(location, `${marker.regionId} must be established by a location`).toBeDefined();
      expect(marker.name).toBe(location?.name);
      expect(marker.terrain).toBe(location?.terrain);
      // A region has exactly one marker; the stable id **is** the region id.
      expect(markerFor(marker.regionId)).toBe(marker);
    }
  });

  it("charts every location region, and nothing else", () => {
    const fromLocations = theatreRegions()
      .map((region) => region.regionId)
      .sort();
    const charted = THEATRE_REGION_MARKERS.map((marker) => marker.regionId).sort();
    expect(charted).toEqual(fromLocations);

    // No duplicates: two markers for one region would make `placementForRegion`
    // pick whichever was placed first, and the marker id is the region id.
    expect(new Set(charted).size).toBe(charted.length);
  });

  it("carries only authored equipment as treasure", () => {
    // The spoils are item ids; a typo would be a hunt that pays nothing. The
    // content tests validate the same table, and this pins the marker-specific
    // half so a new region's spoils cannot silently regress.
    const authored = new Set<string>(EQUIPMENT_KEYS);
    for (const marker of THEATRE_REGION_MARKERS) {
      for (const rule of marker.treasure) {
        expect(
          authored.has(rule.itemId),
          `${marker.regionId} pays unknown item ${rule.itemId}`,
        ).toBe(true);
      }
    }
  });
});

describe("campaign markers — the theatre can reach the work (T215)", () => {
  it("opens with the company's home charted and nothing more", () => {
    // FFTA grows its world map one area token at a time (T073), so the campaign
    // must **not** open with the whole war charted — the marker palette would be
    // empty and the map would be a solved puzzle. The opening theatre is the
    // company's home; the rest is charted on the march.
    const state = createCampaignState(createDemoCampaign());
    expect(state.save.map.placements).toHaveLength(1);
    expect(state.save.map.placements[0]?.marker.regionId).toBe(state.save.company.theatre.regionId);
  });

  it("charts a region on the march, so every posting is reachable", () => {
    // The invariant that matters: for **every** region the authored contracts
    // post work in, a march gets the company there. Two regions (the ridge, the
    // green valley) used to be posted but not charted, which made those postings
    // dead — the Mess offered a march that threw
    // `region … is not on the campaign map`.
    for (const regionId of contractRegions()) {
      const state = createCampaignState(createDemoCampaign());
      const home = state.save.company.theatre.regionId;

      const marched = marchToRegion(state, asRegionId(regionId));
      expect(marched.save.company.theatre.regionId, `${regionId} is unreachable`).toBe(regionId);
      expect(placementForRegion(marched.save.map, asRegionId(regionId))).toBeDefined();

      // A march to new ground charts exactly one marker and costs the calendar
      // at least a day; marching to the ground underfoot does neither.
      if (regionId === home) {
        expect(marched.save.map.placements).toHaveLength(state.save.map.placements.length);
        expect(marched.save.company.theatre.day).toBe(state.save.company.theatre.day);
      } else {
        expect(marched.save.map.placements).toHaveLength(state.save.map.placements.length + 1);
        expect(marched.save.company.theatre.day).toBeGreaterThan(state.save.company.theatre.day);
      }
    }
  });

  it("refuses to chart a region the locations do not author", () => {
    // "not charted yet" and "not in the theatre" are different answers: an
    // unauthored region must still fail loudly rather than inventing a marker.
    const state = createCampaignState(createDemoCampaign());
    expect(chartRegion(state, asRegionId("koringwood"))).toBe(state);
    expect(() => marchToRegion(state, asRegionId("koringwood"))).toThrow(/not on the campaign map/);
  });

  it("does not re-chart a region the company is already standing in", () => {
    const state = createCampaignState(createDemoCampaign());
    const home = state.save.company.theatre.regionId as string;
    const again = marchToRegion(state, asRegionId(home));
    expect(again.save.map.placements).toHaveLength(state.save.map.placements.length);
    expect(again.save.company.theatre.day).toBe(state.save.company.theatre.day);
  });
});
