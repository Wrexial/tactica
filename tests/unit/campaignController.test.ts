/**
 * Campaign controller — deploying an action (T164).
 *
 * The controller used to open a battle only for a contract that *posted* a map,
 * so taking one of the map-less contracts charged the fee and returned no
 * battle. `battleMapFor` now resolves a contract that **names** a reused board
 * as well, and this test pins the controller path for that case.
 */

import { describe, expect, it } from "vitest";

import {
  advanceCampaignBattle,
  campaignCommissionBlockers,
  commissionSoldier,
  createCampaignState,
  updateRosterMember,
  createDemoCampaign,
  createNewCampaign,
  restoreCampaign,
  resumeCampaign,
  startCampaignBattle,
  huntCampaignTreasure,
  marchToRegion,
  placeCampaignMarker,
  recruitReserve,
  recruitingOffers,
  recruitLevelFor,
  tradeKit,
} from "../../src/app/campaignController";
import {
  createCampaignMarker,
  isHunted,
  placementBlockers,
  type CampaignMapState,
  type CampaignMarker,
} from "../../src/engine/campaignMap";
import { buyPriceOf, createDepot, inventoryCount, type Depot } from "../../src/engine/depot";
import { travelTo, withHonours, spendCrowns } from "../../src/engine/company";
import { getContract } from "../../src/data/contracts";
import {
  asContractId,
  type ContractId,
  asDepotId,
  asEquipmentId,
  asMapTokenId,
  asPostId,
  asRegionId,
  asUnitId,
} from "../../src/engine/ids";
import { coord, type Coord } from "../../src/engine/grid";
import { hashBattleState } from "../../src/engine/serialize";
import { createPostAssignment, deriveMemberStats } from "../../src/engine/progression/posts";
import { createUnit } from "../../src/engine/unit";
import { deserializeCampaign, serializeCampaign } from "../../src/persist/campaign";

describe("startCampaignBattle (T164)", () => {
  it("opens a battle for a contract that names a reused board", () => {
    const state = createCampaignState(createDemoCampaign());
    const started = startCampaignBattle(state, asContractId("take-the-mill"));

    expect(started.contractId).toBe("take-the-mill");
    expect(started.save.progress.activeContractId).toBe("take-the-mill");
    expect(started.battle).not.toBeNull();
    expect(started.battle?.units.some((unit) => unit.side === "enemy")).toBe(true);
  });

  it("still opens a battle for a contract posted by its own map", () => {
    const state = createCampaignState(createDemoCampaign());
    const started = startCampaignBattle(state, asContractId("break-the-bridge"));

    expect(started.contractId).toBe("break-the-bridge");
    expect(started.battle).not.toBeNull();
  });
});

/* --------------------------------------------------------------------------
 * T179 — a No-Man's Land keeps its dead
 *
 * `resolveAftermath` and `commanderKoEndsCampaign` were written and tested, and
 * `battleReportFromState` accepted `lostIds` — but settlement never passed any,
 * so no knockout was ever permanent and no commander's fall ever ended a run.
 * The regime now rides on the battle (T172/T173), so settlement can ask it.
 * ------------------------------------------------------------------------ */

describe("settling a lawless action (T179)", () => {
  /** Force a finished battle on the live campaign state, with `downed` KO'd. */
  function finishWith(state: ReturnType<typeof startCampaignBattle>, downed: readonly string[]) {
    const battle = state.battle;
    if (battle === null) throw new Error("the action has no battle");
    const units = battle.units.map((unit) =>
      downed.some((id) => id === unit.id) ? { ...unit, hp: 0, mp: 0 } : unit,
    );
    const finished = {
      ...battle,
      units,
      phase: "finished" as const,
      outcome: "companyVictory" as const,
    };
    return { ...state, battle: finished };
  }

  it("strikes the fallen from the roster on lawless ground", () => {
    const opened = startCampaignBattle(
      inRegion(createCampaignState(createDemoCampaign()), asContractId("carry-the-pass")),
      asContractId("carry-the-pass"),
    );
    expect(opened.battle?.rules.field.lawless).toBe(true);

    const companyId = opened.battle!.units.find((unit) => unit.side === "company")!.id;
    const settled = advanceCampaignBattle(finishWith(opened, [companyId]));

    // T208 — the opening company is three soldiers, so a lawless action can cost
    // more than one: the test downed one and asserts it is among the lost.
    expect(settled.state.result?.lostIds).toContain(companyId);
    expect(settled.state.save.company.roster.some((member) => member.unit.id === companyId)).toBe(
      false,
    );
  });

  it("recovers every casualty on ordinary ground", () => {
    const opened = startCampaignBattle(
      createCampaignState(createDemoCampaign()),
      asContractId("break-the-bridge"),
    );
    expect(opened.battle?.rules.field.lawless).toBe(false);

    const companyId = opened.battle!.units.find((unit) => unit.side === "company")!.id;
    const settled = advanceCampaignBattle(finishWith(opened, [companyId]));

    expect(settled.state.result?.lostIds).toEqual([]);
    expect(settled.state.result?.campaignOver).toBe(false);
    expect(settled.state.save.company.roster.some((member) => member.unit.id === companyId)).toBe(
      true,
    );
  });

  it("ends the campaign when the commander falls on lawless ground", () => {
    const opened = startCampaignBattle(
      inRegion(createCampaignState(createDemoCampaign()), asContractId("carry-the-pass")),
      asContractId("carry-the-pass"),
    );
    const commander = opened.battle?.rules.commanderId;
    expect(commander).toBeDefined();

    const settled = advanceCampaignBattle(finishWith(opened, [commander as string]));
    expect(settled.state.result?.campaignOver).toBe(true);
    expect(settled.state.result?.lostIds).toContain(commander);
  });

  it("does not end the campaign when the commander falls on ordinary ground", () => {
    const opened = startCampaignBattle(
      createCampaignState(createDemoCampaign()),
      asContractId("break-the-bridge"),
    );
    const commander = opened.battle?.rules.commanderId;
    expect(commander).toBeDefined();

    const settled = advanceCampaignBattle(finishWith(opened, [commander as string]));
    expect(settled.state.result?.campaignOver).toBe(false);
    expect(settled.state.result?.lostIds).toEqual([]);
  });
});

/* --------------------------------------------------------------------------
 * T183 — a Commission rides into the action
 *
 * The Provost honours `BattleState.rules.commissions` (T174) and the company can
 * now buy a medal with a Regimental Honour. This pins the journey: award it in
 * camp, take a contract, and the deployed battle carries the shield.
 * ------------------------------------------------------------------------ */

/**
 * T204 — put the company in the region `contractId` is posted in, so a test can
 * accept it the way a player must: by marching there first.
 */
function inRegion(state: ReturnType<typeof createCampaignState>, contractId: ContractId) {
  const contract = getContract(contractId as Parameters<typeof getContract>[0]);
  const regionId = contract.regionId ?? "sainte-colombe";
  return {
    ...state,
    save: { ...state.save, company: travelTo(state.save.company, asRegionId(regionId)) },
  };
}

/** Small alias so the medal tests read as prose. */
function startBattleFor(state: ReturnType<typeof createCampaignState>, id: string) {
  return startCampaignBattle(state, asContractId(id));
}

describe("commissions reaching the field (T183)", () => {
  it("carries an awarded Commission into the next battle", () => {
    const started = createCampaignState(createDemoCampaign());
    const soldierId = started.save.company.roster[0]!.unit.id;
    const honoured = withHonours(started.save.company, 3);
    const withMedal = commissionSoldier(
      { ...started, save: { ...started.save, company: honoured } },
      soldierId,
    );

    expect(withMedal.save.company.commissions).toEqual([{ unitId: soldierId }]);
    expect(withMedal.save.company.honours).toBe(2);

    const opened = startBattleFor(withMedal, "break-the-bridge");
    expect(opened.battle?.rules.commissions).toEqual([{ unitId: soldierId }]);
  });

  it("refuses a medal the company cannot pay for", () => {
    const started = createCampaignState(createDemoCampaign());
    const soldierId = started.save.company.roster[0]!.unit.id;
    const broke = {
      ...started,
      save: { ...started.save, company: withHonours(started.save.company, 0) },
    };

    expect(campaignCommissionBlockers(broke, soldierId)).toEqual(["insufficient-honours"]);
    expect(commissionSoldier(broke, soldierId)).toBe(broke);
  });
});

/* --------------------------------------------------------------------------
 * T196 — the camp edits the company
 *
 * The suite used to hold the roster in component state, so a post or kit change
 * survived exactly one render. The camp is the company: an edit must reach the
 * save the Field deploys from.
 * ------------------------------------------------------------------------ */

describe("writing camp edits back to the roster (T196)", () => {
  it("replaces one soldier's record and leaves the rest alone", () => {
    const started = createCampaignState(createDemoCampaign());
    const soldier = started.save.company.roster[0]!;

    const changed = updateRosterMember(started, {
      unit: { ...soldier.unit, name: "Sgt. Aubry (brevet)" },
      assignment: soldier.assignment,
      recruitedOnDay: soldier.recruitedOnDay,
    });

    expect(changed).not.toBe(started);
    expect(changed.save.company.roster[0]?.unit.name).toBe("Sgt. Aubry (brevet)");
    // Everyone else is untouched, and the input save is not mutated.
    expect(changed.save.company.roster[1]).toBe(started.save.company.roster[1]);
    expect(started.save.company.roster[0]?.unit.name).toBe("Sgt. Aubry");
  });

  it("survives a contract, so the Field deploys the edited soldier", () => {
    const started = createCampaignState(createDemoCampaign());
    const soldier = started.save.company.roster[0]!;
    const edited = updateRosterMember(started, {
      unit: soldier.unit,
      assignment: createPostAssignment({ primaryPostId: asPostId("grenadier"), power: "france" }),
      recruitedOnDay: soldier.recruitedOnDay,
    });

    const opened = startCampaignBattle(
      inRegion(edited, asContractId("break-the-bridge")),
      asContractId("break-the-bridge"),
    );
    const deployed = opened.battle?.units.find((unit) => unit.id === soldier.unit.id);
    expect(deployed?.postId).toBe("grenadier");
  });

  it("ignores an edit for a soldier who is not on the roll", () => {
    const started = createCampaignState(createDemoCampaign());
    const stranger = {
      unit: createUnit({
        id: asUnitId("unit-stranger"),
        name: "A Stranger",
        power: "france",
        postId: asPostId("fusilier"),
        level: 1,
        at: coord(0, 0),
        stats: { hp: 40, mp: 10, atk: 20, def: 10, mag: 5, res: 5, spd: 20, move: 4, jump: 2 },
      }),
      assignment: createPostAssignment({ primaryPostId: asPostId("fusilier"), power: "france" }),
    };
    expect(updateRosterMember(started, stranger)).toBe(started);
  });
});

/* --------------------------------------------------------------------------
 * T197 — the Quartermaster trades the campaign's war chest
 *
 * The depot screens kept their own copy of the company and the reserve, so a
 * purchase was spent against the authored demo company and the Mess never saw
 * it. Every trade now writes through to the save.
 * ------------------------------------------------------------------------ */

/** A depot in the campaign's opening region, stocked with one authored item. */
function quartermaster(): Depot {
  return createDepot({
    id: asDepotId("depot-test"),
    name: "Test Quartermaster",
    regionId: asRegionId("sainte-colombe"),
    power: "france",
    stock: ["charleville-musket"],
  });
}

describe("trading kit for the campaign (T197)", () => {
  it("spends campaign Crowns and moves the item into the campaign reserve", () => {
    const started = createCampaignState(createDemoCampaign());
    const crownsBefore = started.save.company.crowns;
    const depot = quartermaster();
    const item = depot.stock[0]!;
    const price = buyPriceOf(depot, item) ?? 0;

    const traded = tradeKit(started, depot, item, "buy");

    expect(traded).not.toBe(started);
    expect(traded.save.company.crowns).toBe(crownsBefore - price);
    expect(inventoryCount(traded.save.inventory, item)).toBe(
      inventoryCount(started.save.inventory, item) + 1,
    );
    // The input save is untouched.
    expect(started.save.company.crowns).toBe(crownsBefore);
  });

  it("earns Crowns back when the reserve is sold", () => {
    const started = createCampaignState(createDemoCampaign());
    const depot = quartermaster();
    const item = depot.stock[0]!;
    // Buy one first so there is something to sell.
    const bought = tradeKit(started, depot, item, "buy");
    const crownsBefore = bought.save.company.crowns;

    const sold = tradeKit(bought, depot, item, "sell");
    expect(sold.save.company.crowns).toBeGreaterThan(crownsBefore);
    expect(inventoryCount(sold.save.inventory, item)).toBe(0);
  });

  it("refuses a trade the depot or the war chest will not allow", () => {
    const started = createCampaignState(createDemoCampaign());
    const depot = quartermaster();
    // Nothing in the reserve yet, so there is nothing to sell.
    expect(tradeKit(started, depot, depot.stock[0]!, "sell")).toBe(started);
    // An item the depot does not stock cannot be bought, even though it is
    // authored kit the company could otherwise carry.
    expect(tradeKit(started, depot, "rifled-piece", "buy")).toBe(started);
  });
});

/* --------------------------------------------------------------------------
 * T198 — the Campaign Map is the campaign's
 *
 * The map screen kept a prototype map in component state, so a player could
 * shape a world nothing else in the game ever read. Placements, marches and
 * hunts now write through to the save.
 * ------------------------------------------------------------------------ */

describe("the campaign map writes through (T198)", () => {
  /** An authored marker, taken from the app's own catalogue. */
  function marker(): CampaignMarker {
    return createCampaignMarker({
      id: asMapTokenId("token-test"),
      name: "Test Marker",
      regionId: asRegionId("blackwood"),
      terrain: "wood",
    });
  }

  /** A slot the marker will take, scanned in canonical order. */
  function freeSlot(map: CampaignMapState, token: CampaignMarker): Coord | undefined {
    for (let y = 0; y < map.grid.height; y++) {
      for (let x = 0; x < map.grid.width; x++) {
        const at = coord(x, y);
        if (placementBlockers(map, token, at).length === 0) return at;
      }
    }
    return undefined;
  }

  it("records a placement on the campaign's map", () => {
    const started = createCampaignState(createDemoCampaign());
    const token = marker();
    const slot = freeSlot(started.save.map, token);
    expect(slot).toBeDefined();

    const placed = placeCampaignMarker(started, token, slot!);
    expect(placed.save.map.placements).toHaveLength(started.save.map.placements.length + 1);
    expect(placed.save.map.placements.at(-1)?.slot).toEqual(slot);
    // The input save is untouched.
    expect(started.save.map.placements).toHaveLength(started.save.map.placements.length);
  });

  it("refuses a placement the slot will not take", () => {
    const started = createCampaignState(createDemoCampaign());
    expect(placeCampaignMarker(started, marker(), coord(99, 99))).toBe(started);
  });

  it("marches the company to a placed region and advances the clock", () => {
    const started = createCampaignState(createDemoCampaign());
    const token = marker();
    const slot = freeSlot(started.save.map, token);
    const placed = placeCampaignMarker(started, token, slot!);

    const marched = marchToRegion(placed, asRegionId("blackwood"));
    expect(marched.save.company.theatre.regionId).toBe("blackwood");
    expect(marched.save.company.theatre.day).toBeGreaterThanOrEqual(
      started.save.company.theatre.day,
    );
  });

  it("hunts a placed slot once and banks the kit", () => {
    const started = createCampaignState(createDemoCampaign());
    const token = marker();
    const slot = freeSlot(started.save.map, token);
    const placed = placeCampaignMarker(started, token, slot!);

    const hunted = huntCampaignTreasure(placed, slot!);
    expect(isHunted(hunted.save.map, slot!)).toBe(true);
    // A second hunt of the same slot changes nothing.
    expect(huntCampaignTreasure(hunted, slot!)).toBe(hunted);
  });
});

/* --------------------------------------------------------------------------
 * T200/T201 — the war resumes, and a restore restores the whole war
 *
 * The shell used to invent a campaign on every load and restore only the save
 * half of a chosen slot, leaving the previous campaign's battle on the Field.
 * ------------------------------------------------------------------------ */

describe("resuming and restoring a campaign (T200/T201)", () => {
  it("resumes a save with no action in flight as a quiet campaign", () => {
    const save = createDemoCampaign();
    const resumed = resumeCampaign(save);
    expect(resumed.save).toBe(save);
    expect(resumed.contractId).toBeNull();
    expect(resumed.battle).toBeNull();
  });

  it("redeploys the battle a save's accepted contract implies", () => {
    const started = createCampaignState(createDemoCampaign());
    const opened = startCampaignBattle(
      inRegion(started, asContractId("break-the-bridge")),
      asContractId("break-the-bridge"),
    );
    expect(opened.battle).not.toBeNull();

    // A save is all the campaign persists: the battle is rebuilt from its own
    // seed and ordering, so a reload lands on the same board.
    const resumed = resumeCampaign(opened.save);
    expect(resumed.contractId).toBe("break-the-bridge");
    expect(resumed.battle).not.toBeNull();
    expect(resumed.battle?.units.length).toBe(opened.battle?.units.length);
    // A resumed battle is deterministic from the save alone: two resumes of the
    // same save are byte-identical. (It is not necessarily identical to the
    // interrupted battle, whose day had already advanced when it deployed.)
    expect(hashBattleState(resumeCampaign(opened.save).battle!)).toBe(
      hashBattleState(resumed.battle!),
    );
  });

  it("restores a save wholly, so no stale battle survives", () => {
    // Campaign A is mid-action…
    const a = startCampaignBattle(
      inRegion(createCampaignState(createDemoCampaign()), asContractId("break-the-bridge")),
      asContractId("break-the-bridge"),
    );
    // …and campaign B is a quiet, fresh ledger.
    const b = createDemoCampaign();

    const restored = restoreCampaign(b);
    expect(restored.contractId).toBeNull();
    expect(restored.battle).toBeNull();
    expect(restored.save.company.crowns).toBe(b.company.crowns);
    // Nothing of campaign A's live battle leaks into the restore.
    expect(a.battle).not.toBeNull();
  });

  it("starts a fresh campaign from the authored opening", () => {
    const fresh = createNewCampaign();
    expect(fresh.contractId).toBeNull();
    expect(fresh.battle).toBeNull();
    expect(fresh.save.company.theatre.day).toBe(12);
    expect(fresh.save.company.crowns).toBe(900);
  });
});

/* --------------------------------------------------------------------------
 * T225 — the recruiting office
 *
 * The guide promises two reservists "waiting at the recruiting office". The
 * engine policy (T069) existed; the campaign glue that signs them did not.
 * ------------------------------------------------------------------------ */

describe("the recruiting office (T225)", () => {
  it("offers the two authored reservists at the company's level and the office fee", () => {
    const offers = recruitingOffers(createNewCampaign());
    expect(offers.map((offer) => offer.id)).toEqual(["unit-voss", "unit-duret"]);
    for (const offer of offers) {
      expect(offer.hired).toBe(false);
      expect(offer.level).toBe(2);
      expect(offer.fee).toBe(350); // RECRUIT_BASE_FEE 200 + (2 - 1) × 150
      expect(offer.blockers).toEqual([]);
    }
    expect(offers[0].power).toBe("austria");
    expect(offers[0].postId).toBe("scout");
  });

  it("signs a reservist with their authored kit, at the company's level, for the fee", () => {
    const before = createNewCampaign();
    const after = recruitReserve(before, "unit-voss");
    expect(after.save.company.roster).toHaveLength(4);
    expect(after.save.company.crowns).toBe(before.save.company.crowns - 350);

    const member = after.save.company.roster.find(
      (entry) => entry.unit.id === asUnitId("unit-voss"),
    );
    expect(member).toBeDefined();
    expect(member?.unit.name).toBe("Lt. Voss");
    expect(member?.unit.power).toBe("austria");
    expect(member?.unit.level).toBe(2);
    expect(member?.unit.equipment.weapon).toBe(asEquipmentId("light-carbine"));
    expect(member?.unit.equipment.accessory).toBe(asEquipmentId("spyglass"));
    expect(member?.unit.stats).toEqual(deriveMemberStats(member!));
    expect(member?.unit.hp).toBe(member?.unit.stats.hp);
    expect(member?.recruitedOnDay).toBe(after.save.company.theatre.day);

    const offers = recruitingOffers(after);
    expect(offers.find((offer) => offer.id === "unit-voss")?.hired).toBe(true);
    expect(offers.find((offer) => offer.id === "unit-duret")?.hired).toBe(false);
  });

  it("refuses a second signing, an unknown reservist and an empty war chest", () => {
    const once = recruitReserve(createNewCampaign(), "unit-voss");
    expect(recruitReserve(once, "unit-voss")).toBe(once);
    expect(recruitReserve(once, "unit-nobody")).toBe(once);

    const broke = createNewCampaign();
    const drained = {
      ...broke,
      save: { ...broke.save, company: spendCrowns(broke.save.company, 800) },
    };
    const offer = recruitingOffers(drained).find((entry) => entry.id === "unit-duret");
    expect(offer?.fee).toBe(350);
    expect(offer?.blockers).toEqual(["insufficient-crowns"]);
    expect(recruitReserve(drained, "unit-duret")).toBe(drained);
  });

  it("keeps the signed soldier in the serialised campaign", () => {
    const recruited = recruitReserve(createNewCampaign(), "unit-voss");
    const restored = deserializeCampaign(serializeCampaign(recruited.save));
    expect(restored.company.roster.map((entry) => entry.unit.id)).toContain(asUnitId("unit-voss"));
    expect(restored.company.crowns).toBe(recruited.save.company.crowns);
  });

  it("signs at the floored average of the roster, never below level 1", () => {
    const base = createNewCampaign().save.company;
    expect(recruitLevelFor(base)).toBe(2);
    const mixed = {
      ...base,
      roster: base.roster.map((member, index) =>
        index === 0 ? { ...member, unit: { ...member.unit, level: 5 } } : member,
      ),
    };
    // Levels 5, 2, 2 average to 3.
    expect(recruitLevelFor(mixed)).toBe(3);
  });
});
