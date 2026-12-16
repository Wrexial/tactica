import { describe, it } from "vitest";
import { runGauntlet, type GauntletPolicy } from "../../src/ai/gauntlet";
import { AGGRESSIVE_FIELD_AI } from "../../src/app/battleRunner";
import { battleMapFor, buildBattleFromContract } from "../../src/app/battleSetup";
import { CONTRACT_LIST } from "../../src/data/contracts";
import type { BattleMapDef } from "../../src/data/maps";
import type { BattleSetup } from "../../src/engine/battle";
import { createCompany, type Company } from "../../src/engine/company";
import { coord } from "../../src/engine/grid";
import { asCompanyId, asPostId, asUnitId } from "../../src/engine/ids";
import { createPostAssignment } from "../../src/engine/progression/posts";
import { createUnit } from "../../src/engine/unit";
const COMPANY_POSTS = [
  "fusilier",
  "grenadier",
  "marksman",
  "surgeon",
  "colour-guard",
  "intelligence-officer",
] as const;
function companyAt(level: number): Company {
  const roster = COMPANY_POSTS.map((post, index) => {
    const assignment = createPostAssignment({ primaryPostId: asPostId(post), power: "france" });
    const unit = createUnit({
      id: asUnitId(`baseline-${index}`),
      name: `Baseline ${index}`,
      power: "france",
      postId: asPostId(post),
      level,
      at: coord(0, 0),
      stats: { hp: 1, mp: 0, atk: 1, def: 1, mag: 1, res: 1, spd: 1, move: 3, jump: 2 },
    });
    return { unit, assignment };
  });
  return createCompany({ id: asCompanyId("baseline-company"), name: "The Baseline", roster });
}
const FIELD: GauntletPolicy = { id: "field-ai", ai: AGGRESSIVE_FIELD_AI };
function run(id: string, level: number, turns: number): string {
  const contract = CONTRACT_LIST.find((c) => c.id === id)!;
  const map = battleMapFor(contract)! as BattleMapDef;
  const outs: string[] = [];
  for (let i = 0; i < 2; i++) {
    const seed = `baseline-${id}-${i}`;
    const battle = buildBattleFromContract(seed, companyAt(level), contract, map);
    const objective =
      map.objective.kind === "survive" || map.objective.kind === "defend"
        ? { ...map.objective, turns }
        : map.objective;
    const setup: BattleSetup = {
      map: battle.map,
      units: battle.units,
      abilities: Object.values(battle.abilities),
      objective,
    };
    const s = runGauntlet(setup, seed, FIELD, FIELD);
    outs.push(
      `${s.outcome?.replace("company", "")} t${s.turns} c${s.unitsLost.company}/e${s.unitsLost.enemy}`,
    );
  }
  return outs.join(" | ");
}
describe("clock matrix", () => {
  it("prints", () => {
    const cases: [string, number[], number[]][] = [
      ["crossed-sabres", [1, 2, 3], [18, 30, 48]],
      ["hold-the-redoubt", [2, 3, 4], [30, 45, 60]],
      ["silence-the-battery", [2, 3, 4], [40, 55, 70]],
      ["hold-the-churchyard", [2, 3, 4], [40, 55, 70]],
      ["sweep-the-ridge", [2, 3, 4], [24, 36, 48]],
    ];
    for (const [id, levels, turnsList] of cases) {
      for (const lvl of levels) {
        for (const t of turnsList) {
          console.log(
            `ROW ${id.padEnd(22)} lvl${lvl} t${String(t).padStart(2)} ${run(id, lvl, t)}`,
          );
        }
      }
    }
  }, 900_000);
});
