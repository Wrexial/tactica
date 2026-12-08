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
  createDemoCampaign,
  startCampaignBattle,
} from "../../src/app/campaignController";
import { withHonours } from "../../src/engine/company";
import { asContractId } from "../../src/engine/ids";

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
      createCampaignState(createDemoCampaign()),
      asContractId("carry-the-pass"),
    );
    expect(opened.battle?.rules.field.lawless).toBe(true);

    const companyId = opened.battle!.units.find((unit) => unit.side === "company")!.id;
    const settled = advanceCampaignBattle(finishWith(opened, [companyId]));

    expect(settled.state.result?.lostIds).toEqual([companyId]);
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
      createCampaignState(createDemoCampaign()),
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
