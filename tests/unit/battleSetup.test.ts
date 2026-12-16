import { describe, expect, it } from "vitest";

import { ABILITIES } from "../../src/data/abilities";
import { CONTRACT_LIST, CONTRACTS } from "../../src/data/contracts";
import {
  ORDER_OF_BATTLE_MAP_IDS,
  findEnemy,
  hasOrderOfBattle,
  orderOfBattleFor,
} from "../../src/data/enemies";
import {
  BATTLE_MAPS,
  BattleMapLookupError,
  battleMapsForContract,
  combatMapForContract,
  getBattleMap,
  hasCombatMap,
  type BattleMapDef,
} from "../../src/data/maps";
import {
  BattleDeploymentError,
  actionSpecFromAbility,
  battleMapFor,
  battleRulesFor,
  battlefieldFor,
  buildBattleFromContract,
  commanderFor,
  isCombatContract,
} from "../../src/app/battleSetup";
import { ARTICLE_LIST } from "../../src/data/articles";
import { isProvostUnit } from "../../src/engine/provost";
import { createCompany, type Company, type RosterMemberInit } from "../../src/engine/company";
import { deriveMemberStats } from "../../src/engine/progression/posts";
import { createDemoCompany } from "../../src/app/campaignController";
import { coord } from "../../src/engine/grid";
import {
  asAbilityId,
  asCompanyId,
  asGuardSortieId,
  asPostId,
  asUnitId,
} from "../../src/engine/ids";
import { createPostAssignment } from "../../src/engine/progression/posts";
import {
  deserializeBattleState,
  hashBattleState,
  serializeBattleState,
} from "../../src/engine/serialize";
import { createUnit } from "../../src/engine/unit";
import type { StatBlock } from "../../src/data/schema";

/* --------------------------------------------------------------------------
 * T118 — Deploy a battle from a contract
 *
 * Pins the task's "done when": `buildBattleFromContract` returns a deterministic
 * `BattleState` from a `Company`, a combat `ContractDef` and its `BattleMapDef`,
 * with the roster on the map's `company` tiles, the authored irregulars on its
 * `enemy` tiles, the map's objective, and both sides' actions. It also pins the
 * failure modes the task calls out: a combat contract with no map and a map with
 * no order of battle both fail loudly.
 * ------------------------------------------------------------------------ */

const SEED = 1809;

/** A generous, combat-ready stat block for test roster members. */
const MEMBER_STATS: StatBlock = {
  hp: 60,
  mp: 24,
  atk: 12,
  def: 8,
  mag: 4,
  res: 6,
  spd: 28,
  move: 4,
  jump: 2,
};

/** A roster member with a valid primary post and a battlefield snapshot. */
function member(id: string, name: string, postId: string): RosterMemberInit {
  const assignment = createPostAssignment({
    primaryPostId: asPostId(postId),
    power: "france",
  });
  const unit = createUnit({
    id: asUnitId(id),
    name,
    power: "france",
    postId: asPostId(postId),
    level: 1,
    at: coord(0, 0),
    stats: { ...MEMBER_STATS },
  });
  return { unit, assignment };
}

/** A company of `size` French soldiers, in roster order. */
function companyOf(size: number): Company {
  const posts = ["fusilier", "fusilier", "surgeon", "fusilier"];
  const roster = Array.from({ length: size }, (_, index) =>
    member(`unit-${index}`, `Soldier ${index}`, posts[index % posts.length] as string),
  );
  return createCompany({
    id: asCompanyId("test-company"),
    name: "The Greycoats",
    roster,
  });
}

/** The zoned deployment tiles of a map side. */
function tilesFor(
  map: BattleMapDef,
  side: "company" | "enemy",
): readonly { x: number; y: number }[] {
  return map.deployment.find((zone) => zone.side === side)?.tiles ?? [];
}

/* --------------------------------------------------------------------------
 * The happy path
 * ------------------------------------------------------------------------ */

describe("buildBattleFromContract (T118)", () => {
  const contract = CONTRACTS["break-the-bridge"];
  const map = BATTLE_MAPS["sainte-colombe-bridge"];

  it("deploys the roster on the map's company tiles", () => {
    const company = companyOf(4);
    const battle = buildBattleFromContract(SEED, company, contract, map);
    const companies = battle.units.filter((unit) => unit.side === "company");
    const companyTiles = tilesFor(map, "company");

    expect(companies).toHaveLength(4);
    for (const unit of companies) {
      expect(
        companyTiles.some((tile) => tile.x === unit.at.x && tile.y === unit.at.y),
        `${unit.id} should stand on a company tile`,
      ).toBe(true);
    }
  });

  it("deploys the order of battle on the map's enemy tiles", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map);
    const enemies = battle.units.filter((unit) => unit.side === "enemy");
    const enemyTiles = tilesFor(map, "enemy");
    const order = orderOfBattleFor(map.id);

    expect(enemies).toHaveLength(order.units.length);
    for (const unit of enemies) {
      expect(
        enemyTiles.some((tile) => tile.x === unit.at.x && tile.y === unit.at.y),
        `${unit.id} should stand on an enemy tile`,
      ).toBe(true);
    }
  });

  it("carries the map's objective and both sides' actions", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map);

    expect(battle.objective?.objective).toEqual(map.objective);
    // The fusilier's signature action is in the company's catalogue.
    expect(battle.abilities["volley-fire"]).toBeDefined();
    // The militia conscript's authored action is in the enemy's catalogue.
    expect(battle.abilities["bayonet-charge"]).toBeDefined();
    // Reactions/traits are read from mastered abilities, not the act catalogue.
    expect(battle.abilities["riposte"]).toBeUndefined();
  });

  it("deploys the Sunken Lane's late-game garrison (T158)", () => {
    const laneContract = CONTRACTS["clear-the-sunken-lane"];
    const laneMap = BATTLE_MAPS["sunken-lane"];
    const battle = buildBattleFromContract(SEED, companyOf(5), laneContract, laneMap);

    const companies = battle.units.filter((unit) => unit.side === "company");
    const enemies = battle.units.filter((unit) => unit.side === "enemy");
    expect(companies).toHaveLength(5);
    expect(enemies.map((unit) => unit.name).sort()).toEqual(
      ["Line Deserter", "Pass Sniper", "Pioneer Section", "Veteran Serjeant"].sort(),
    );
    expect(battle.objective?.objective).toEqual({ kind: "rout", defeated: 3 });
  });

  it("deploys the Churchyard siege (T159)", () => {
    const siegeContract = CONTRACTS["hold-the-churchyard"];
    const siegeMap = BATTLE_MAPS["churchyard-stand"];
    const battle = buildBattleFromContract(SEED, companyOf(6), siegeContract, siegeMap);

    const companies = battle.units.filter((unit) => unit.side === "company");
    const enemies = battle.units.filter((unit) => unit.side === "enemy");
    expect(companies).toHaveLength(6);
    expect(enemies).toHaveLength(6);
    expect(battle.objective?.objective).toEqual({
      kind: "defend",
      at: { x: 7, y: 4 },
      turns: 40,
    });
  });

  it("deploys the headquarters command garrison (T161)", () => {
    const raidContract = CONTRACTS["take-the-headquarters"];
    const raidMap = BATTLE_MAPS["headquarters-raid"];
    const battle = buildBattleFromContract(SEED, companyOf(6), raidContract, raidMap);

    const companies = battle.units.filter((unit) => unit.side === "company");
    const enemies = battle.units.filter((unit) => unit.side === "enemy");
    expect(companies).toHaveLength(6);
    expect(enemies.map((unit) => unit.name).sort()).toEqual(
      [
        "Enemy Captain",
        "Enemy General",
        "Line Deserter",
        "Old Guard Detachment",
        "Pass Sniper",
        "Veteran Serjeant",
      ].sort(),
    );
    expect(battle.objective?.objective).toEqual({ kind: "capture", at: { x: 8, y: 4 } });
  });

  it("resolves a battlefield and a garrison for every combat contract (T164)", () => {
    const combat = CONTRACT_LIST.filter(isCombatContract);
    expect(combat.length).toBeGreaterThan(0);
    for (const entry of combat) {
      const map = battleMapFor(entry);
      expect(map, `${entry.id} must resolve a battle map`).not.toBeNull();
      const resolved = map as BattleMapDef;
      expect(
        hasOrderOfBattle(resolved.id),
        `${entry.id} fights on ${resolved.id}, which needs a garrison`,
      ).toBe(true);

      // The whole board deploys: a company and the authored garrison.
      const battle = buildBattleFromContract(SEED, companyOf(4), entry, resolved);
      expect(
        battle.units.filter((unit) => unit.side === "company").length,
        `${entry.id} fields a company`,
      ).toBeGreaterThan(0);
      expect(
        battle.units.filter((unit) => unit.side === "enemy"),
        `${entry.id} fields its garrison`,
      ).toHaveLength(orderOfBattleFor(resolved.id).units.length);
      expect(battle.objective?.objective, `${entry.id} carries an objective`).toEqual(
        resolved.objective,
      );
    }
  });

  it("never asks for more routs than the garrison can supply (T167)", () => {
    for (const map of Object.values(BATTLE_MAPS)) {
      if (map.objective.kind !== "rout") continue;
      const garrison = hasOrderOfBattle(map.id) ? orderOfBattleFor(map.id).units.length : 0;
      expect(
        map.objective.defeated,
        `${map.id} needs ${map.objective.defeated} defeats from a ${garrison}-troop garrison`,
      ).toBeLessThanOrEqual(garrison);
    }
  });

  it("builds a battle from a contract that names a reused board (T164)", () => {
    const mill = CONTRACTS["take-the-mill"];
    const map = battleMapFor(mill);
    expect(map?.id).toBe("millford-crossing");

    const battle = buildBattleFromContract(SEED, companyOf(3), mill, map as BattleMapDef);
    expect(battle.units.filter((unit) => unit.side === "company")).toHaveLength(3);
    expect(battle.units.filter((unit) => unit.side === "enemy")).toHaveLength(4);
    expect(battle.objective?.objective).toEqual(map?.objective);
  });

  it("re-derives company stats from the primary post and deploys at full strength", () => {
    const source = member("unit-0", "Soldier 0", "fusilier");
    const wounded = createUnit({
      ...source.unit,
      hp: 1,
      mp: 0,
      judgePoints: 4,
    });
    const battle = buildBattleFromContract(
      SEED,
      createCompany({
        id: asCompanyId("wounded"),
        name: "The Greycoats",
        roster: [{ unit: wounded, assignment: source.assignment }],
      }),
      contract,
      map,
    );

    const [unit] = battle.units.filter((candidate) => candidate.side === "company");
    expect(unit).toBeDefined();
    expect(unit?.hp).toBe(unit?.stats.hp);
    expect(unit?.mp).toBe(unit?.stats.mp);
    expect(unit?.judgePoints).toBe(0);
    expect(unit?.conditions).toEqual([]);
    expect(unit?.stats.move).toBeGreaterThan(0);
    expect(unit?.stats.hp).toBeGreaterThan(1);
  });

  it("applies an authored level override from the order of battle", () => {
    const battle = buildBattleFromContract(
      SEED,
      companyOf(2),
      CONTRACTS["clear-the-forest-bands"],
      BATTLE_MAPS["blackwood-picket"],
    );
    const guerrilla = battle.units.find((unit) => unit.name === "Blackwood Guerrilla");
    // The order of battle fields it at level 2, below its authored level 3.
    expect(guerrilla?.level).toBe(2);
  });

  it("is deterministic: the same seed and inputs produce the same state hash", () => {
    const first = buildBattleFromContract(SEED, companyOf(3), contract, map);
    const second = buildBattleFromContract(SEED, companyOf(3), contract, map);
    expect(hashBattleState(first)).toBe(hashBattleState(second));
    expect(first).toEqual(second);
  });

  it("leaves the company and its roster untouched", () => {
    const company = companyOf(3);
    const before = JSON.stringify(company);
    buildBattleFromContract(SEED, company, contract, map);
    expect(JSON.stringify(company)).toBe(before);
  });
});

/* --------------------------------------------------------------------------
 * The action bridge (AbilityDef → ActionSpec)
 * ------------------------------------------------------------------------ */

describe("actionSpecFromAbility (T118)", () => {
  it("maps the numeric and targeting fields of a hostile action", () => {
    const ability = ABILITIES["volley-fire"];
    const spec = actionSpecFromAbility(ability);

    expect(spec.id).toBe("volley-fire");
    expect(spec.mpCost).toBe(ability.mpCost);
    expect(spec.chargeTime).toBe(ability.chargeTime);
    expect(spec.range).toBe(ability.range);
    expect(spec.power).toBe(ability.power);
    expect(spec.aoeShape).toBe(ability.aoeShape);
    expect(spec.target).toBe(ability.target);
    expect(spec.effects?.[0]).toMatchObject({
      kind: "steel",
      power: ability.power,
      element: ability.element,
    });
  });

  it("translates an ally heal into a Medicine effect", () => {
    const spec = actionSpecFromAbility(ABILITIES["surgical-dressing"]);
    expect(spec.target).toBe("ally");
    expect(spec.effects?.[0]).toMatchObject({ kind: "heal", power: 60 });
  });

  it("translates a zero-power buff into the condition it applies", () => {
    const spec = actionSpecFromAbility(ABILITIES["close-order-drill"]);
    expect(spec.effects).toEqual([{ kind: "condition", conditionId: "protect" }]);
  });

  it("translates a cleanse into cleanse effects for each condition", () => {
    const spec = actionSpecFromAbility(ABILITIES["cleanse-ailment"]);
    expect(spec.effects?.length).toBeGreaterThan(0);
    expect(spec.effects?.every((effect) => effect.kind === "cleanse")).toBe(true);
  });
});

/* --------------------------------------------------------------------------
 * Loud failures
 * ------------------------------------------------------------------------ */

describe("buildBattleFromContract failures (T118)", () => {
  const company = companyOf(2);

  it("refuses a non-combat (detachment) contract", () => {
    expect(isCombatContract(CONTRACTS["forage-the-valley"])).toBe(false);
    expect(() =>
      buildBattleFromContract(
        SEED,
        company,
        CONTRACTS["forage-the-valley"],
        BATTLE_MAPS["green-valley-forage"],
      ),
    ).toThrow(BattleDeploymentError);
  });

  it("refuses a combat contract that posts no battle map", () => {
    expect(hasCombatMap("carry-the-pass")).toBe(false);
    expect(() =>
      buildBattleFromContract(
        SEED,
        company,
        CONTRACTS["carry-the-pass"],
        BATTLE_MAPS["sainte-colombe-bridge"],
      ),
    ).toThrow(BattleDeploymentError);
  });

  it("refuses a map that a different contract posts", () => {
    expect(() =>
      buildBattleFromContract(
        SEED,
        company,
        CONTRACTS["break-the-bridge"],
        BATTLE_MAPS["farmhouse-assault"],
      ),
    ).toThrow(BattleDeploymentError);
  });

  it("refuses a map with no authored order of battle", () => {
    const noGarrison: BattleMapDef = {
      ...getBattleMap("pay-chest-escort"),
      contractId: "break-the-bridge",
    };
    expect(hasOrderOfBattle("pay-chest-escort")).toBe(false);
    expect(() =>
      buildBattleFromContract(SEED, company, CONTRACTS["break-the-bridge"], noGarrison),
    ).toThrow(BattleDeploymentError);
    expect(() => orderOfBattleFor("pay-chest-escort")).toThrow(RangeError);
  });

  it("resolves a contract's map, or throws a lookup error", () => {
    expect(combatMapForContract("break-the-bridge").id).toBe("sainte-colombe-bridge");
    // A contract that **names** its board resolves through `battleMapFor`, while
    // the "posted by a map" lookup still has nothing for it (T164).
    expect(battleMapFor(CONTRACTS["carry-the-pass"])?.id).toBe("highland-pass");
    expect(() => combatMapForContract("carry-the-pass")).toThrow(BattleMapLookupError);
  });
});

/* --------------------------------------------------------------------------
 * Order-of-battle integrity (the authored table)
 * ------------------------------------------------------------------------ */

describe("orders of battle (T118)", () => {
  it("stations every troop on a unique enemy deployment tile", () => {
    for (const mapId of ORDER_OF_BATTLE_MAP_IDS) {
      const map = BATTLE_MAPS[mapId];
      const order = orderOfBattleFor(mapId);
      const enemyTiles = tilesFor(map, "enemy");
      const seen = new Set<string>();

      expect(order.mapId).toBe(mapId);
      expect(order.units.length).toBeGreaterThan(0);
      for (const unit of order.units) {
        expect(findEnemy(unit.enemyId), `${mapId} → ${unit.enemyId}`).toBeDefined();
        expect(
          enemyTiles.some((tile) => tile.x === unit.at.x && tile.y === unit.at.y),
          `${mapId}: ${unit.enemyId} at {${unit.at.x},${unit.at.y}} is off-zone`,
        ).toBe(true);
        const key = `${unit.at.x},${unit.at.y}`;
        expect(seen.has(key), `${mapId}: two troops on ${key}`).toBe(false);
        seen.add(key);
      }
    }
  });

  it("gives every combat map that a contract posts a garrison", () => {
    for (const contract of Object.values(CONTRACTS)) {
      if (!isCombatContract(contract)) continue;
      for (const map of battleMapsForContract(contract.id)) {
        expect(hasOrderOfBattle(map.id), `${contract.id} → ${map.id}`).toBe(true);
      }
    }
  });

  it("covers every authored combat map", () => {
    // The nine maps a combat contract can reach all carry a garrison.
    expect(ORDER_OF_BATTLE_MAP_IDS.length).toBeGreaterThanOrEqual(9);
    expect(new Set(ORDER_OF_BATTLE_MAP_IDS).size).toBe(ORDER_OF_BATTLE_MAP_IDS.length);
  });
});

/* --------------------------------------------------------------------------
 * T173 — the posting and the arbiter reach the field
 *
 * A campaign battle must be fought under the law of its day, with a Provost
 * Marshal on the ground, and a lawless No-Man's Land must have neither. These
 * tests pin the deployment half: which regime a map resolves to, which posting
 * survives it, and where (and whether) the arbiter stands.
 * ------------------------------------------------------------------------ */

describe("the legal regime of a deployment (T173)", () => {
  const contract = CONTRACTS["break-the-bridge"];
  const map = BATTLE_MAPS["sainte-colombe-bridge"];

  it("resolves an ordinary location to Articles in force", () => {
    const field = battlefieldFor(map);
    expect(field.lawless).toBe(false);
    const rules = battleRulesFor(map, { articles: [ARTICLE_LIST[0]!] });
    expect(rules.orders.articles.map((article) => article.id)).toEqual([ARTICLE_LIST[0]!.id]);
    expect(rules.orders.lawless).toBe(false);
  });

  it("resolves a No-Man's Land location to a lawless, empty regime", () => {
    const highlands = BATTLE_MAPS["highland-pass"];
    expect(battlefieldFor(highlands).lawless).toBe(true);
    const rules = battleRulesFor(highlands, { articles: [ARTICLE_LIST[0]!] });
    expect(rules.orders.articles).toEqual([]);
    expect(rules.orders.lawless).toBe(true);
  });

  it("keeps a sandbox deployment under no standing order", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map);
    expect(battle.rules.orders.articles).toEqual([]);
    expect(battle.rules.field.lawless).toBe(false);
  });

  it("posts the day's Articles on the field", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map, {
      articles: [ARTICLE_LIST[0]!],
    });
    expect(battle.rules.orders.articles.map((article) => article.id)).toEqual([
      ARTICLE_LIST[0]!.id,
    ]);
  });

  it("carries the story unlocks and the commander into the battle", () => {
    const company = companyOf(4);
    const commander = commanderFor(company, map);
    const battle = buildBattleFromContract(SEED, company, contract, map, {
      unlockedGuardSorties: [asGuardSortieId("old-guard")],
      commanderId: commander,
    });
    expect(battle.rules.unlockedGuardSorties).toEqual(["old-guard"]);
    expect(battle.rules.commanderId).toBe(commander);
    expect(commander).toBe(company.roster[0]!.unit.id);
  });

  it("drops an explicit commander the deployment zone cannot field", () => {
    // The bridge fields three soldiers, so the fourth never takes the ground.
    const company = companyOf(6);
    const reserve = company.roster[5]!.unit.id;
    expect(commanderFor(company, map, reserve)).toBeUndefined();
  });

  it("deploys a neutral Provost Marshal off the deployment zones", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map, {
      articles: [ARTICLE_LIST[0]!],
    });
    const marshals = battle.units.filter(isProvostUnit);
    expect(marshals).toHaveLength(1);
    const marshal = marshals[0]!;
    expect(marshal.side).toBe("neutral");
    const zoned = [...tilesFor(map, "company"), ...tilesFor(map, "enemy")];
    expect(zoned.some((tile) => tile.x === marshal.at.x && tile.y === marshal.at.y)).toBe(false);
    // Nobody else stands there, and the arbiter is not hostile to either side.
    expect(
      battle.units.filter((unit) => unit.at.x === marshal.at.x && unit.at.y === marshal.at.y),
    ).toHaveLength(1);
    expect(marshal.stats.atk).toBe(0);
  });

  it("deploys no Provost at all in a No-Man's Land", () => {
    const highlands = BATTLE_MAPS["highland-pass"];
    const highlandContract = CONTRACTS["carry-the-pass"];
    const battle = buildBattleFromContract(SEED, companyOf(4), highlandContract, highlands, {
      articles: [ARTICLE_LIST[0]!],
    });
    expect(battle.units.filter(isProvostUnit)).toHaveLength(0);
    expect(battle.rules.field.lawless).toBe(true);
  });

  it("keeps the deployment deterministic with the arbiter on the field", () => {
    const company = companyOf(4);
    const first = buildBattleFromContract(SEED, company, contract, map, {
      articles: [ARTICLE_LIST[0]!],
    });
    const second = buildBattleFromContract(SEED, company, contract, map, {
      articles: [ARTICLE_LIST[0]!],
    });
    expect(hashBattleState(second)).toBe(hashBattleState(first));
  });

  it("places the arbiter on the same ground on every campaign board", () => {
    for (const candidate of CONTRACT_LIST) {
      if (!isCombatContract(candidate)) continue;
      const board = battleMapFor(candidate);
      if (board === null) continue;
      const battle = buildBattleFromContract(SEED, companyOf(4), candidate, board);
      const marshals = battle.units.filter(isProvostUnit);
      if (battle.rules.field.lawless) {
        expect(marshals).toHaveLength(0);
        continue;
      }
      expect(marshals).toHaveLength(1);
      const zoned = [...tilesFor(board, "company"), ...tilesFor(board, "enemy")];
      const at = marshals[0]!.at;
      expect(zoned.some((tile) => tile.x === at.x && tile.y === at.y)).toBe(false);
    }
  });
});

/* --------------------------------------------------------------------------
 * T177 — the company's Volleys and the story's Guard Sorties are catalogued
 * ------------------------------------------------------------------------ */

describe("Volley and Guard Sortie catalogues (T177)", () => {
  const contract = CONTRACTS["break-the-bridge"];
  const map = BATTLE_MAPS["sainte-colombe-bridge"];

  /** A company whose soldiers have a volley in their C-Ability slot. */
  function volleyCompany(): Company {
    const assignment = createPostAssignment({
      primaryPostId: asPostId("fusilier"),
      power: "france",
      slots: { volley: asAbilityId("massed-volley") },
    });
    const unit = createUnit({
      id: asUnitId("unit-fusilier"),
      name: "Soldier",
      power: "france",
      postId: asPostId("fusilier"),
      level: 1,
      at: coord(0, 0),
      stats: { ...MEMBER_STATS },
    });
    return createCompany({
      id: asCompanyId("volley-company"),
      name: "The Volley Company",
      roster: [{ unit, assignment }],
    });
  }

  it("catalogues a V-Ability carried in a soldier's volley slot", () => {
    const battle = buildBattleFromContract(SEED, volleyCompany(), contract, map);
    expect(Object.keys(battle.volleys)).toEqual(["massed-volley"]);
    expect(battle.volleys["massed-volley"]?.target).toBe("enemy");
  });

  it("catalogues nothing when no soldier carries a volley", () => {
    const battle = buildBattleFromContract(SEED, companyOf(4), contract, map);
    expect(battle.volleys).toEqual({});
  });

  it("catalogues a Guard Sortie only once the story has unlocked it", () => {
    const without = buildBattleFromContract(SEED, companyOf(4), contract, map);
    expect(without.guardSorties).toEqual({});
    // Nothing is callable in a battle that carries no unlocks, either.
    expect(without.rules.unlockedGuardSorties).toEqual([]);

    const withUnlock = buildBattleFromContract(SEED, companyOf(4), contract, map, {
      unlockedGuardSorties: [asGuardSortieId("old-guard")],
    });
    expect(Object.keys(withUnlock.guardSorties)).toEqual(["old-guard"]);
    expect(withUnlock.rules.unlockedGuardSorties).toEqual(["old-guard"]);
  });

  it("survives a save round-trip with both catalogues populated", () => {
    const battle = buildBattleFromContract(SEED, volleyCompany(), contract, map, {
      unlockedGuardSorties: [asGuardSortieId("grand-battery")],
    });
    const restored = deserializeBattleState(serializeBattleState(battle));
    expect(Object.keys(restored.volleys)).toEqual(Object.keys(battle.volleys));
    expect(Object.keys(restored.guardSorties)).toEqual(Object.keys(battle.guardSorties));
  });
});

/* --------------------------------------------------------------------------
 * T182 — the downhill range bonus reaches the battle
 *
 * The targeting rule already extended a ranged order's reach from high ground;
 * nothing authored asked for it. The schema now carries `elevationBonus`, the
 * translator passes it through, and the long-range fire orders opt in.
 * ------------------------------------------------------------------------ */

describe("elevation range bonus (T182)", () => {
  it("carries the authored flag into the battle spec", () => {
    const shell = actionSpecFromAbility(ABILITIES["shell-fire"]!);
    expect(shell.elevationBonus).toBe(true);
    // A bayonet charge never silently gains reach from a hill.
    const bayonet = actionSpecFromAbility(ABILITIES["bayonet-charge"]!);
    expect(bayonet.elevationBonus).toBeUndefined();
  });

  it("authors it on the long-range fire orders", () => {
    // The opt-ins are authored per ability (a signal or a dressing-down at long
    // reach is not fire and stays off the list), so this pins the fire orders
    // whose fiction is "the high ground commands the ground below".
    for (const id of [
      "shell-fire",
      "rocket-ladder",
      "bombard-the-crossroads",
      "massed-volley",
      "rolling-fire",
    ] as const) {
      expect(ABILITIES[id].elevationBonus, id).toBe(true);
    }
    // Nothing with a reach of one tile opts in: a bayonet charge is a charge.
    for (const ability of Object.values(ABILITIES)) {
      if (ability.range > 1) continue;
      expect(ability.elevationBonus, ability.id).toBe(false);
    }
  });
});

describe("deployment fields the soldier the camp shows (T221)", () => {
  it("derives every deployed soldier's block with their kit", () => {
    // The barracks adds the kit to the stat line; the field used to re-derive
    // from post growth alone, so a musket and a uniform that read as +Steel and
    // +HP in the camp were discarded at deployment.
    const company = createDemoCompany();
    const contract = CONTRACT_LIST.find((entry) => entry.id === "break-the-bridge");
    expect(contract).toBeDefined();
    const map = battleMapFor(contract as never);
    expect(map).not.toBeNull();

    const battle = buildBattleFromContract("t221", company, contract as never, map as never);
    const fielded = battle.units.filter((unit) => unit.side === "company");
    expect(fielded.length).toBeGreaterThan(0);

    for (const unit of fielded) {
      const member = company.roster.find((entry) => entry.unit.id === unit.id);
      expect(member, `${unit.id} must come from the roster`).toBeDefined();
      if (member === undefined) continue;
      expect(unit.stats).toEqual(deriveMemberStats(member));
      expect(unit.hp).toBe(unit.stats.hp);
    }
  });

  it("stores a stat line whose movement rates are not zero", () => {
    for (const member of createDemoCompany().roster) {
      expect(member.unit.stats.move).toBeGreaterThan(0);
      expect(member.unit.stats.jump).toBeGreaterThan(0);
      expect(member.unit.stats).toEqual(deriveMemberStats(member));
      expect(member.unit.hp).toBe(member.unit.stats.hp);
    }
  });
});

/* --------------------------------------------------------------------------
 * T229 — every deployed soldier carries their own action loadout
 * ------------------------------------------------------------------------ */

describe("per-soldier action loadouts (T229)", () => {
  it("stamps each deployed soldier with the orders their record grants", () => {
    const contract = CONTRACTS["break-the-bridge"];
    const map = BATTLE_MAPS["sainte-colombe-bridge"];
    const battle = buildBattleFromContract(SEED, createDemoCompany(), contract, map);

    const aubry = battle.units.find((unit) => unit.id === asUnitId("unit-aubry"))!;
    expect(aubry.actionIds).toContain(asAbilityId("bayonet-charge"));
    expect(aubry.actionIds).toContain(asAbilityId("volley-fire"));
    expect(aubry.actionIds).toContain(asAbilityId("close-order-drill"));
    // A fusilier does not get the forager's orders.
    expect(aubry.actionIds).not.toContain(asAbilityId("pillage"));

    const okafor = battle.units.find((unit) => unit.id === asUnitId("unit-okafor"))!;
    expect(okafor.actionIds).toContain(asAbilityId("pillage"));
    expect(okafor.actionIds).not.toContain(asAbilityId("volley-fire"));

    for (const enemy of battle.units.filter((unit) => unit.side === "enemy")) {
      // Every soldier carries the universal basic attack.
      expect(enemy.actionIds).toContain(asAbilityId("bayonet-charge"));
    }

    const provost = battle.units.find(isProvostUnit)!;
    expect(provost.actionIds).toEqual([]);
    expect(battle.abilities["bayonet-charge"]).toBeDefined();
  });
});
