import { describe, expect, it } from "vitest";

import {
  AiError,
  DEFAULT_UTILITY_WEIGHTS,
  articleBreaches,
  articleSubjectForCandidate,
  chooseCommand,
  chooseTurn,
  ISOLATION_SUPPORT_RADIUS,
  OBJECTIVE_PULL_RANGE,
  exposureAt,
  holdsTheGround,
  isolationAt,
  objectivePull,
  objectiveTileOf,
  owesTheAttack,
  targetThreat,
  weightsFromProfile,
  type UtilityAbilitySpec,
} from "../../src/ai/utility";
import {
  NAIVE_INTENTS,
  NaiveAiError,
  chooseNaiveCommand,
  chooseNaiveTurn,
} from "../../src/ai/naive";
import {
  ELAN_ROUTED_PENALTY,
  ELAN_SHAKEN_PENALTY,
  classifyAbility,
  consumableScarcity,
  effectiveHeal,
  elanBudget,
  elanCostPenalty,
  evaluateAbility,
  healNeed,
  healUrgencyBonus,
  projectedMorale,
} from "../../src/ai/heuristics";
import {
  DECISION_BUDGET_MS,
  DEFAULT_DIFFICULTY,
  DIFFICULTY_TIERS,
  chooseTurnWithDifficulty,
  createDifficultyRng,
  difficultySeed,
  difficultyWeights,
  makeDifficulty,
  resolveDifficulty,
  rollBlunder,
} from "../../src/ai/difficulty";
import {
  AutoBattleError,
  DEFAULT_CONTROL_POLICY,
  autoBattleAllies,
  controlOwnerOf,
  isAiControlled,
  isPlayerControlled,
  makeControlPolicy,
  runAutoBattle,
  runAutoTurn,
  withSideControl,
  withUnitControl,
} from "../../src/app/autoBattle";
import { ARTICLES } from "../../src/data/articles";
import { AI_PROFILES } from "../../src/data/enemies/profiles";
import type { StatBlock } from "../../src/data/schema";
import { createBattleOrders } from "../../src/engine/actions/orders";
import type { ActionSpec } from "../../src/engine/actions/resolve";
import { createBattle, step, type BattleState } from "../../src/engine/battle";
import type { GuardSortieSpec } from "../../src/engine/actions/guardSortie";
import type { VolleySpec } from "../../src/engine/actions/volley";
import { GUARD_SORTIE_COST } from "../../src/engine/rules/honour";
import { createArticlesField } from "../../src/engine/rules/noMansLand";
import { honourOrderCandidates } from "../../src/ai/utility";
import { coord, type Coord } from "../../src/engine/grid";
import {
  asAbilityId,
  asConditionId,
  asGuardSortieId,
  asPostId,
  asRegionId,
  asUnitId,
  type UnitId,
} from "../../src/engine/ids";
import { commission } from "../../src/engine/rules/articles";
import { createTerrainMap } from "../../src/engine/terrain";
import { createUnit, type Unit, type UnitInit } from "../../src/engine/unit";
import { forecastAbility } from "../../src/ui/battleForecast";

/* --------------------------------------------------------------------------
 * T095 — Utility-based AI
 *
 * Pins the behaviour the Phase 9 AI depends on: targets are scored by expected
 * damage, kill potential, threat and positioning; the winner is returned as
 * ordinary, replayable commands; and the engine would accept every order the AI
 * issues. The scoring primitives are deterministic and never mutate the battle
 * (`agents.md` §2, §7).
 * ------------------------------------------------------------------------ */

const ACTOR_ID = asUnitId("unit-actor");
const WEAK_ID = asUnitId("unit-weak");
const TOUGH_ID = asUnitId("unit-tough");
const FAR_ID = asUnitId("unit-far");
const GUARD_ID = asUnitId("unit-guard");

const ACTOR_STATS: StatBlock = {
  hp: 60,
  mp: 20,
  atk: 20,
  def: 8,
  mag: 5,
  res: 8,
  spd: 30,
  move: 4,
  jump: 2,
};

const ENEMY_STATS: StatBlock = {
  hp: 50,
  mp: 4,
  atk: 10,
  def: 10,
  mag: 5,
  res: 10,
  spd: 10,
  move: 4,
  jump: 2,
};

const MAP = createTerrainMap(8, 8, "field");

const MUSKET: ActionSpec = {
  id: asAbilityId("musket-fire"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 100,
};

const BAYONET: ActionSpec = {
  id: asAbilityId("bayonet"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 120,
};

const CANISTER: ActionSpec = {
  id: asAbilityId("canister"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 200,
};

/** Identical to {@link MUSKET} except for a long wind-up (mapping §12). */
const SLOW_MUSKET: ActionSpec = {
  id: asAbilityId("slow-musket"),
  mpCost: 0,
  chargeTime: 20,
  range: 5,
  power: 100,
};

function makeUnit(
  id: UnitId,
  at: Coord,
  side: "company" | "enemy",
  stats: StatBlock,
  overrides: Partial<UnitInit> = {},
): Unit {
  return createUnit({
    id,
    name: `Soldier ${id}`,
    power: "france",
    postId: asPostId("fusilier"),
    side,
    level: 1,
    at,
    stats: { ...stats },
    ...overrides,
  });
}

function makeBattle(
  units: readonly Unit[],
  abilities: readonly ActionSpec[] = [MUSKET, BAYONET],
): BattleState {
  return createBattle(1815, { map: MAP, units, abilities });
}

/* --------------------------------------------------------------------------
 * Threat & exposure
 * ------------------------------------------------------------------------ */

describe("targetThreat", () => {
  it("scores a standing soldier by its offensive stats", () => {
    const unit = makeUnit(WEAK_ID, coord(0, 0), "enemy", ENEMY_STATS);
    expect(targetThreat(unit)).toBe(15); // atk 10 + mag 5
  });

  it("treats a soldier out of action as no threat", () => {
    const down = makeUnit(WEAK_ID, coord(0, 0), "enemy", ENEMY_STATS, { hp: 0 });
    expect(targetThreat(down)).toBe(0);
  });
});

describe("exposureAt", () => {
  it("measures the return fire a covered tile invites", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(GUARD_ID, coord(0, 1), "enemy", ENEMY_STATS),
    ]);
    const actor = battle.units[0];

    // (0,2) is adjacent to the enemy's canister; (6,6) is out of every reach.
    expect(
      exposureAt(battle, actor, coord(0, 2), { abilities: { canister: CANISTER } }),
    ).toBeGreaterThan(0);
    expect(exposureAt(battle, actor, coord(6, 6), { abilities: { canister: CANISTER } })).toBe(0);
  });

  it("never counts the soldier as its own threat", () => {
    const battle = makeBattle([makeUnit(GUARD_ID, coord(0, 1), "enemy", ENEMY_STATS)]);
    const enemy = battle.units[0];
    // The only soldier on the field is the one being asked about, and it does
    // not threaten itself.
    expect(exposureAt(battle, enemy, coord(0, 1), { abilities: { canister: CANISTER } })).toBe(0);
  });
});

describe("isolationAt (T154)", () => {
  it("counts only the excess of reachable enemies over supporting allies", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const ally = makeUnit(asUnitId("unit-ally"), coord(1, 0), "company", ACTOR_STATS);
    const secondAlly = makeUnit(asUnitId("unit-ally-2"), coord(0, 1), "company", ACTOR_STATS);
    const nearEnemy = makeUnit(asUnitId("unit-enemy-near"), coord(2, 0), "enemy", ENEMY_STATS);

    // One threat within its Move+1, two supporters inside the radius: sheltered.
    const safe = makeBattle([actor, ally, secondAlly, nearEnemy]);
    expect(isolationAt(safe, actor, coord(0, 0))).toBe(0);

    // Alone against the same threat: one point of exposure.
    const alone = makeBattle([actor, nearEnemy]);
    expect(isolationAt(alone, actor, coord(0, 0))).toBe(1);
  });

  it("ignores enemies that cannot reach the tile and soldiers out of action", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const distant = makeUnit(asUnitId("unit-enemy-far"), coord(7, 7), "enemy", ENEMY_STATS);
    const downedAlly = makeUnit(asUnitId("unit-ally-down"), coord(1, 0), "company", ACTOR_STATS, {
      hp: 0,
    });
    const battle = makeBattle([actor, distant, downedAlly]);

    expect(isolationAt(battle, actor, coord(0, 0))).toBe(0);
    expect(ISOLATION_SUPPORT_RADIUS).toBe(3);

    // The ally is inside the radius but out of action, so it supports nobody.
    const withEnemy = makeBattle([
      actor,
      distant,
      downedAlly,
      makeUnit(asUnitId("unit-enemy-near"), coord(2, 0), "enemy", ENEMY_STATS),
    ]);
    expect(isolationAt(withEnemy, actor, coord(0, 0))).toBe(1);
  });

  it("steers the AI away from an isolated advance", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const allies = [
      makeUnit(asUnitId("unit-ally-a"), coord(0, 1), "company", ACTOR_STATS),
      makeUnit(asUnitId("unit-ally-b"), coord(1, 1), "company", ACTOR_STATS),
    ];
    const enemies = [
      makeUnit(asUnitId("unit-enemy-a"), coord(7, 4), "enemy", ENEMY_STATS),
      makeUnit(asUnitId("unit-enemy-b"), coord(7, 5), "enemy", ENEMY_STATS),
      makeUnit(asUnitId("unit-enemy-c"), coord(7, 6), "enemy", ENEMY_STATS),
    ];
    // No action catalogue: the enemies cannot shoot, so position is the only
    // thing left to score. Isolation is made decisive and every other
    // positional term is switched off.
    const battle = makeBattle([actor, ...allies, ...enemies], []);
    const plan = chooseTurn({ ...battle, currentActorId: actor.id }, actor.id, {
      abilities: {},
      weights: {
        ...DEFAULT_UTILITY_WEIGHTS,
        isolation: 1000,
        advance: 0,
        moveCost: 0,
        cover: 0,
        brace: 0,
      },
    });

    const destination = plan.destination;
    const support = allies.some(
      (ally) =>
        Math.abs(ally.at.x - destination.x) + Math.abs(ally.at.y - destination.y) <=
        ISOLATION_SUPPORT_RADIUS,
    );
    expect(support).toBe(true);
  });
});

describe("objective awareness (T160)", () => {
  const MAP_8 = MAP;

  it("reads the point a capture or defend objective is fought over", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const capture = createBattle(1815, {
      map: MAP_8,
      units: [actor],
      objective: { kind: "capture", at: coord(6, 6) },
    });
    expect(objectiveTileOf(capture)).toEqual({ x: 6, y: 6 });

    const defend = createBattle(1815, {
      map: MAP_8,
      units: [actor],
      objective: { kind: "defend", at: coord(2, 5), turns: 4 },
    });
    expect(objectiveTileOf(defend)).toEqual({ x: 2, y: 5 });

    for (const objective of [
      { kind: "annihilation" as const },
      { kind: "rout" as const, defeated: 2 },
      { kind: "survive" as const, turns: 3 },
    ]) {
      const battle = createBattle(1815, { map: MAP_8, units: [actor], objective });
      expect(objectiveTileOf(battle)).toBeNull();
    }
  });

  it("scores closing on the point and holding it", () => {
    const tile = coord(6, 6);
    expect(OBJECTIVE_PULL_RANGE).toBe(4);
    // Marches four tiles closer from the far corner.
    expect(objectivePull(coord(0, 0), coord(4, 4), tile)).toBe(4);
    // Steps away from six tiles out to seven.
    expect(objectivePull(coord(4, 2), coord(3, 2), tile)).toBe(-1);
    // Stands on the point: closing bonus plus the holding bonus.
    expect(objectivePull(coord(4, 4), tile, tile)).toBe(OBJECTIVE_PULL_RANGE + 4);
    expect(objectivePull(coord(0, 0), tile, tile)).toBe(OBJECTIVE_PULL_RANGE * 2);
  });

  it("marches the company toward a capture point", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const tile = coord(6, 6);
    const battle = createBattle(1815, {
      map: MAP_8,
      units: [actor],
      objective: { kind: "capture", at: tile },
    });
    const plan = chooseTurn({ ...battle, currentActorId: actor.id }, actor.id, {
      abilities: {},
      weights: {
        ...DEFAULT_UTILITY_WEIGHTS,
        objective: 1000,
        advance: 0,
        isolation: 0,
        moveCost: 0,
        cover: 0,
        brace: 0,
      },
    });

    const distance = (at: Coord): number => Math.abs(at.x - tile.x) + Math.abs(at.y - tile.y);
    // Move 4, so the best a single turn can do is close four tiles.
    expect(distance(plan.destination)).toBe(distance(actor.at) - 4);
    expect(plan.score.objective).toBeGreaterThan(0);
  });

  it("marches an enemy onto a defended point too", () => {
    const defender = makeUnit(GUARD_ID, coord(6, 6), "company", ACTOR_STATS);
    const attacker = makeUnit(ACTOR_ID, coord(0, 0), "enemy", ENEMY_STATS);
    const tile = coord(6, 6);
    const battle = createBattle(1815, {
      map: MAP_8,
      units: [defender, attacker],
      objective: { kind: "defend", at: tile, turns: 4 },
    });
    const plan = chooseTurn({ ...battle, currentActorId: attacker.id }, attacker.id, {
      abilities: {},
      weights: {
        ...DEFAULT_UTILITY_WEIGHTS,
        objective: 1000,
        advance: 0,
        isolation: 0,
        moveCost: 0,
        cover: 0,
        brace: 0,
      },
    });

    const distance = (at: Coord): number => Math.abs(at.x - tile.x) + Math.abs(at.y - tile.y);
    expect(distance(plan.destination)).toBe(distance(attacker.at) - 4);
  });

  it("leaves objectives with no point to hold alone", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const battle = createBattle(1815, {
      map: MAP_8,
      units: [actor],
      objective: { kind: "annihilation" },
    });
    const plan = chooseTurn({ ...battle, currentActorId: actor.id }, actor.id, {
      abilities: {},
      weights: { ...DEFAULT_UTILITY_WEIGHTS, objective: 1000 },
    });
    expect(plan.score.objective).toBe(0);
  });
});

/* --------------------------------------------------------------------------
 * T216 — objective roles on clocked boards
 *
 * A `survive` or `defend` board runs a clock: the company wins by outlasting
 * it, so the enemy owes the attack. The scorer used to have no notion of that
 * and let the attackers hold their deployment tiles under return fire; these
 * tests pin the role, the press and the garrison that keep a defend tile held.
 * ------------------------------------------------------------------------ */

describe("objective roles (T216)", () => {
  const company = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
  const enemy = makeUnit(WEAK_ID, coord(7, 0), "enemy", ENEMY_STATS);

  it("names the enemy as the side that owes the attack on a clocked objective", () => {
    const clocked = [
      { kind: "survive" as const, turns: 12 },
      { kind: "defend" as const, at: coord(1, 1), turns: 12 },
    ];
    for (const objective of clocked) {
      const battle = createBattle(1815, { map: MAP, units: [company, enemy], objective });
      expect(owesTheAttack(battle, enemy), objective.kind).toBe(true);
      expect(owesTheAttack(battle, company), objective.kind).toBe(false);
    }

    const open = [
      { kind: "annihilation" as const },
      { kind: "rout" as const, defeated: 1 },
      { kind: "capture" as const, at: coord(3, 3) },
    ];
    for (const objective of open) {
      const battle = createBattle(1815, { map: MAP, units: [company, enemy], objective });
      expect(owesTheAttack(battle, enemy), objective.kind).toBe(false);
      expect(owesTheAttack(battle, company), objective.kind).toBe(false);
    }
    const sandbox = makeBattle([company, enemy]);
    expect(owesTheAttack(sandbox, enemy)).toBe(false);
  });

  it("names the company as the side holding the ground on a defend board", () => {
    const defend = createBattle(1815, {
      map: MAP,
      units: [company, enemy],
      objective: { kind: "defend", at: coord(1, 1), turns: 6 },
    });
    expect(holdsTheGround(defend, company)).toBe(true);
    expect(holdsTheGround(defend, enemy)).toBe(false);

    const survive = createBattle(1815, {
      map: MAP,
      units: [company, enemy],
      objective: { kind: "survive", turns: 6 },
    });
    expect(holdsTheGround(survive, company)).toBe(false);
    expect(holdsTheGround(makeBattle([company, enemy]), company)).toBe(false);
  });

  it("presses home when the side owes the attack, dropping exposure and the brace", () => {
    // No action in the catalogue: positioning is the only thing left to score.
    // The company's musket still makes the destination exposed, and the brace
    // is made enormous, so only the attacker's `press` rule can move the enemy.
    const weights = {
      ...DEFAULT_UTILITY_WEIGHTS,
      damage: 0,
      kill: 0,
      threat: 0,
      flank: 0,
      elevation: 0,
      objective: 0,
      garrison: 0,
      advance: 0,
      press: 1,
      exposure: 1000,
      brace: 1000,
      moveCost: 0,
      isolation: 0,
      cover: 0,
    };
    const survive = createBattle(1815, {
      map: MAP,
      units: [company, enemy],
      abilities: [MUSKET],
      objective: { kind: "survive", turns: 12 },
    });
    const pressing = chooseTurn({ ...survive, currentActorId: enemy.id }, enemy.id, {
      weights,
    });
    expect(pressing.score.pressing).toBe(true);
    expect(pressing.destination.x).toBeLessThan(enemy.at.x);

    const annihilation = createBattle(1815, {
      map: MAP,
      units: [company, enemy],
      abilities: [MUSKET],
      objective: { kind: "annihilation" },
    });
    const holding = chooseTurn({ ...annihilation, currentActorId: enemy.id }, enemy.id, {
      weights,
    });
    expect(holding.score.pressing).toBe(false);
    expect(holding.destination).toEqual(enemy.at);
  });

  it("keeps a defender on the defended tile it is holding", () => {
    const tile = coord(2, 2);
    const holder = makeUnit(ACTOR_ID, tile, "company", ACTOR_STATS);
    const foe = makeUnit(WEAK_ID, coord(7, 5), "enemy", ENEMY_STATS);
    const weights = {
      ...DEFAULT_UTILITY_WEIGHTS,
      garrison: 10_000,
      exposure: 0,
      advance: 0,
      isolation: 0,
      moveCost: 0,
      cover: 0,
      brace: 0,
    };
    const defend = createBattle(1815, {
      map: MAP,
      units: [holder, foe],
      abilities: [MUSKET],
      objective: { kind: "defend", at: tile, turns: 20 },
    });
    const garrisoned = chooseTurn({ ...defend, currentActorId: holder.id }, holder.id, {
      weights,
    });
    expect(garrisoned.destination).toEqual(tile);
    expect(garrisoned.score.garrison).toBe(1);

    // Without the defended tile, the same soldier takes the offered shot.
    const annihilation = createBattle(1815, {
      map: MAP,
      units: [holder, foe],
      abilities: [MUSKET],
      objective: { kind: "annihilation" },
    });
    const chasing = chooseTurn({ ...annihilation, currentActorId: holder.id }, holder.id, {
      weights,
    });
    expect(chasing.score.garrison).toBe(0);
    expect(chasing.destination).not.toEqual(tile);
  });
});

/* --------------------------------------------------------------------------
 * Target selection
 * ------------------------------------------------------------------------ */

describe("chooseTurn — target selection", () => {
  it("prefers the finishing stroke over a fresh wound", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
      makeUnit(TOUGH_ID, coord(2, 2), "enemy", ENEMY_STATS, { hp: 50 }),
    ]);

    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.target).not.toBeNull();
    expect(plan.target?.kind).toBe("unit");
    if (plan.target?.kind === "unit") {
      expect(plan.target.unitId).toBe(WEAK_ID);
    }
    expect(plan.score.killThreat).toBeGreaterThan(0);
  });
});

/* --------------------------------------------------------------------------
 * Charge time
 * ------------------------------------------------------------------------ */

describe("chooseTurn — charge time", () => {
  it("prefers an immediate order over an identical charged one", () => {
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(3, 0), "enemy", ENEMY_STATS),
      ],
      [SLOW_MUSKET, MUSKET],
    );

    const plan = chooseTurn(battle, ACTOR_ID);

    // Same power, range and cost — only the wind-up differs, so the instant
    // shot must win and carry no charge penalty.
    expect(plan.abilityId).toBe(MUSKET.id);
    expect(plan.score.chargePenalty).toBe(0);
  });

  it("prices a slow order's wind-up into its score", () => {
    const slowBreacher: ActionSpec = {
      id: asAbilityId("slow-breacher"),
      mpCost: 0,
      chargeTime: 20,
      range: 5,
      power: 400,
    };
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(3, 0), "enemy", ENEMY_STATS),
      ],
      [slowBreacher],
    );

    const plan = chooseTurn(battle, ACTOR_ID);

    // The blow is heavy enough that the AI still takes it, and the breakdown
    // must charge the full wind-up against the score.
    expect(plan.abilityId).toBe(slowBreacher.id);
    expect(plan.score.chargePenalty).toBe(20 * DEFAULT_UTILITY_WEIGHTS.charge);
  });
});

/* --------------------------------------------------------------------------
 * Movement
 * ------------------------------------------------------------------------ */

describe("chooseTurn — movement", () => {
  it("marches into range before it fires", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);

    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.abilityId).toBe(MUSKET.id);
    expect(plan.commands).toHaveLength(2);
    expect(plan.commands[0]?.kind).toBe("move");
    expect(plan.commands[1]?.kind).toBe("act");
    expect(plan.moveCost).toBeGreaterThan(0);
  });

  it("advances toward the enemy when it has no shot", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);

    const plan = chooseTurn(battle, ACTOR_ID, {
      weights: { damage: 0, kill: 0, threat: 0, healing: 0, brace: 0 },
      abilities: { bayonet: BAYONET },
    });
    // With only the point-blank bayonet, the AI must close the distance.
    expect(plan.intent).toBe("advance");
    expect(plan.destination).not.toEqual(coord(0, 0));
    expect(plan.commands[0]?.kind).toBe("move");
  });

  it("never marches twice in one turn", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);
    const moved = step(battle, {
      kind: "move",
      unitId: ACTOR_ID,
      path: [coord(0, 0), coord(1, 0)],
    });
    expect(moved.rejection).toBeUndefined();

    const plan = chooseTurn(moved.state, ACTOR_ID);
    expect(plan.commands.every((command) => command.kind !== "move")).toBe(true);
  });
});

/* --------------------------------------------------------------------------
 * Affordability & legality
 * ------------------------------------------------------------------------ */

describe("chooseTurn — only legal commands", () => {
  it("issues orders the engine accepts", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
    ]);

    const command = chooseCommand(battle, ACTOR_ID);
    const result = step(battle, command);
    expect(result.rejection).toBeUndefined();
  });

  it("replays a whole plan through step without a rejection", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);

    let working = battle;
    for (const command of chooseTurn(battle, ACTOR_ID).commands) {
      const result = step(working, command);
      expect(result.rejection).toBeUndefined();
      working = result.state;
    }
  });

  it("will not spend Élan it does not have", () => {
    const expensive: ActionSpec = { ...MUSKET, mpCost: 10 };
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 0 }),
        makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS),
      ],
      [expensive],
    );

    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.abilityId).toBeNull();
    expect(plan.commands.some((command) => command.kind === "act")).toBe(false);
  });

  it("throws when the soldier is not deployed", () => {
    const battle = makeBattle([makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS)]);
    expect(() => chooseTurn(battle, asUnitId("ghost"))).toThrow(AiError);
  });
});

/* --------------------------------------------------------------------------
 * Purity & determinism
 * ------------------------------------------------------------------------ */

describe("chooseTurn — purity", () => {
  it("never mutates the battle and is deterministic", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
      makeUnit(TOUGH_ID, coord(3, 3), "enemy", ENEMY_STATS),
    ]);

    const before = JSON.stringify(battle);
    const first = chooseTurn(battle, ACTOR_ID);
    const second = chooseTurn(battle, ACTOR_ID);

    expect(second).toEqual(first);
    expect(JSON.stringify(battle)).toBe(before);
  });
});

/* --------------------------------------------------------------------------
 * Profile weights
 * ------------------------------------------------------------------------ */

describe("weightsFromProfile", () => {
  it("values kills and exposure differently by temperament", () => {
    const aggressive = weightsFromProfile(AI_PROFILES.aggressive);
    const defensive = weightsFromProfile(AI_PROFILES.defensive);

    expect(aggressive.kill).toBeGreaterThanOrEqual(DEFAULT_UTILITY_WEIGHTS.kill);
    expect(defensive.moveCost).toBe(4); // `holdGround`
    expect(aggressive.exposure).toBeLessThan(defensive.exposure);
  });

  it("raises the flank weight for cavalry", () => {
    const cavalry = weightsFromProfile(AI_PROFILES.cavalry);
    expect(cavalry.flank).toBeGreaterThan(DEFAULT_UTILITY_WEIGHTS.flank);
  });
});

/* --------------------------------------------------------------------------
 * T096 — Article-aware AI
 *
 * The AI reads the day's Articles of War and refuses to plan a breach unless
 * the soldier holds a Commission (the Colours). The tests pin the done-when
 * directly: an uncommissioned soldier avoids a forbidden act, while a
 * commissioned one may still take it.
 * ------------------------------------------------------------------------ */

/** A high-power charge forbidden by `no-bayonet` (action target). */
const BAYONET_CHARGE: UtilityAbilitySpec = {
  id: asAbilityId("bayonet-charge"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 300,
  effects: [{ kind: "steel", power: 300 }],
};

/** The legal fallback: a weaker, longer-ranged musket shot. */
const MUSKET_SPEC: UtilityAbilitySpec = {
  id: MUSKET.id,
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 100,
  effects: [{ kind: "steel", power: 100 }],
};

/** A fire-typed strike, forbidden by `no-fire` (element target). */
const FIRE_STRIKE: UtilityAbilitySpec = {
  id: asAbilityId("fire-strike"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 150,
  effects: [{ kind: "steel", power: 150, element: "fire" }],
};

/** The legal, cold-typed counterpart. */
const ICE_STRIKE: UtilityAbilitySpec = {
  id: asAbilityId("ice-strike"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 100,
  effects: [{ kind: "steel", power: 100, element: "ice" }],
};

/** A rifle attack, forbidden by `no-rifle` (weapon target). */
const RIFLE_SHOT: UtilityAbilitySpec = {
  id: asAbilityId("rifle-shot"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 150,
  weaponType: "rifle",
  effects: [{ kind: "steel", power: 150 }],
};

/** The legal, musket-armed counterpart. */
const MUSKET_SHOT: UtilityAbilitySpec = {
  id: asAbilityId("musket-shot"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 100,
  weaponType: "musket",
  effects: [{ kind: "steel", power: 100 }],
};

const ABILITIES = {
  [BAYONET_CHARGE.id]: BAYONET_CHARGE,
  [MUSKET_SPEC.id]: MUSKET_SPEC,
  [FIRE_STRIKE.id]: FIRE_STRIKE,
  [ICE_STRIKE.id]: ICE_STRIKE,
  [RIFLE_SHOT.id]: RIFLE_SHOT,
  [MUSKET_SHOT.id]: MUSKET_SHOT,
} as const;

/** A battle whose catalogue carries the given abilities (default: all). */
function articleBattle(
  units: readonly Unit[],
  abilities: readonly UtilityAbilitySpec[] = Object.values(ABILITIES),
): BattleState {
  return makeBattle(units, abilities);
}

const OPTIONS = { abilities: ABILITIES } as const;

const BAYONET_OPTIONS = {
  abilities: { [BAYONET_CHARGE.id]: BAYONET_CHARGE, [MUSKET_SPEC.id]: MUSKET_SPEC },
} as const;

const FIRE_OPTIONS = {
  abilities: { [FIRE_STRIKE.id]: FIRE_STRIKE, [ICE_STRIKE.id]: ICE_STRIKE },
} as const;

const WEAPON_OPTIONS = {
  abilities: { [RIFLE_SHOT.id]: RIFLE_SHOT, [MUSKET_SHOT.id]: MUSKET_SHOT },
} as const;

/** An adjacent enemy, so every melee strike is in reach. */
function adjacentBattle(actorPost = "fusilier"): BattleState {
  return articleBattle(
    [
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { postId: asPostId(actorPost) }),
      makeUnit(WEAK_ID, coord(0, 1), "enemy", ENEMY_STATS),
    ],
    [BAYONET_CHARGE, MUSKET_SPEC],
  );
}

describe("chooseTurn — Articles of War", () => {
  it("picks the weaker legal order over a forbidden one", () => {
    const battle = adjacentBattle();
    const orders = createBattleOrders([ARTICLES["no-bayonet"]]);

    // Sanity: without a posting the forbidden charge is the better stroke.
    expect(chooseTurn(battle, ACTOR_ID, BAYONET_OPTIONS).abilityId).toBe(BAYONET_CHARGE.id);

    const plan = chooseTurn(battle, ACTOR_ID, { ...BAYONET_OPTIONS, orders });
    expect(plan.abilityId).toBe(MUSKET_SPEC.id);
    expect(plan.score.unlawful).toBe(false);
    expect(plan.breaches).toEqual([]);
  });

  it("lets a commissioned soldier break the Article", () => {
    const battle = adjacentBattle();
    const orders = createBattleOrders([ARTICLES["no-bayonet"]]);

    const plan = chooseTurn(battle, ACTOR_ID, {
      ...BAYONET_OPTIONS,
      orders,
      commissions: [commission(ACTOR_ID)],
    });
    expect(plan.abilityId).toBe(BAYONET_CHARGE.id);
    // The breach is reported for the trace even though it was permitted.
    expect(plan.score.unlawful).toBe(true);
    expect(plan.breaches).toEqual([ARTICLES["no-bayonet"].id]);
  });

  it("ignores a lawless field's posting (no Provost, no breach)", () => {
    const battle = adjacentBattle();
    const orders = createBattleOrders([ARTICLES["no-bayonet"]], { lawless: true });

    expect(chooseTurn(battle, ACTOR_ID, { ...BAYONET_OPTIONS, orders }).abilityId).toBe(
      BAYONET_CHARGE.id,
    );
  });

  it("avoids an element it is forbidden to use", () => {
    const battle = articleBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "enemy", ENEMY_STATS),
      ],
      [FIRE_STRIKE, ICE_STRIKE],
    );
    const orders = createBattleOrders([ARTICLES["no-fire"]]);

    expect(chooseTurn(battle, ACTOR_ID, FIRE_OPTIONS).abilityId).toBe(FIRE_STRIKE.id);
    expect(chooseTurn(battle, ACTOR_ID, { ...FIRE_OPTIONS, orders }).abilityId).toBe(ICE_STRIKE.id);
  });

  it("avoids a forbidden weapon family", () => {
    const battle = articleBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "enemy", ENEMY_STATS),
      ],
      [RIFLE_SHOT, MUSKET_SHOT],
    );
    const orders = createBattleOrders([ARTICLES["no-rifle"]]);

    expect(chooseTurn(battle, ACTOR_ID, WEAPON_OPTIONS).abilityId).toBe(RIFLE_SHOT.id);
    expect(chooseTurn(battle, ACTOR_ID, { ...WEAPON_OPTIONS, orders }).abilityId).toBe(
      MUSKET_SHOT.id,
    );
  });

  it("will not act when every order is forbidden by post", () => {
    // `no-forager` forbids any action taken by a forager, so the only available
    // order is off the table; the soldier may still reposition but never act.
    const battle = articleBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { postId: asPostId("forager") }),
      makeUnit(WEAK_ID, coord(0, 1), "enemy", ENEMY_STATS),
    ]);
    const orders = createBattleOrders([ARTICLES["no-forager"]]);

    const plan = chooseTurn(battle, ACTOR_ID, { ...OPTIONS, orders });
    expect(plan.abilityId).toBeNull();
    expect(plan.intent).not.toBe("act");
    expect(plan.commands.some((command) => command.kind === "act")).toBe(false);
    expect(plan.breaches).toEqual([]);
  });

  it("refuses to march under a no-withdrawal order", () => {
    // The enemy is six tiles away, so every plan needs a march; the order bans
    // movement outright and the soldier braces in place.
    const battle = articleBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);
    const orders = createBattleOrders([ARTICLES["no-withdrawal"]]);

    const plan = chooseTurn(battle, ACTOR_ID, { ...OPTIONS, orders });
    expect(plan.commands.some((command) => command.kind === "move")).toBe(false);
    expect(plan.destination).toEqual(coord(0, 0));
    expect(plan.intent).toBe("hold");
    expect(plan.breaches).toEqual([]);
  });

  it("still marches under no-withdrawal when commissioned", () => {
    const battle = articleBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(FAR_ID, coord(0, 6), "enemy", ENEMY_STATS),
    ]);
    const orders = createBattleOrders([ARTICLES["no-withdrawal"]]);

    const plan = chooseTurn(battle, ACTOR_ID, {
      ...OPTIONS,
      orders,
      commissions: [commission(ACTOR_ID)],
    });
    expect(plan.moveCost).toBeGreaterThan(0);
    expect(plan.score.unlawful).toBe(true);
  });

  it("is law-agnostic when no posting is supplied", () => {
    const battle = adjacentBattle();
    expect(chooseTurn(battle, ACTOR_ID, BAYONET_OPTIONS).abilityId).toBe(BAYONET_CHARGE.id);
  });
});

describe("articleSubjectForCandidate", () => {
  it("exposes the actor's post, weapon and element only when it acts", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, {
      postId: asPostId("forager"),
    });

    // A hold exposes no facts at all; a march exposes only the `move` fact, so
    // an idle soldier is never judged as if it had taken an action.
    expect(articleSubjectForCandidate(actor, null, false)).toEqual({});
    expect(articleSubjectForCandidate(actor, null, true)).toEqual({ moved: true });

    const subject = articleSubjectForCandidate(actor, RIFLE_SHOT, false);
    expect(subject.actionId).toBe(RIFLE_SHOT.id);
    expect(subject.postId).toBe("forager");
    expect(subject.weaponTypes).toEqual(["rifle"]);
  });

  it("reports the forbidding Articles a subject breaks", () => {
    const orders = createBattleOrders([ARTICLES["no-rifle"]]);
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);

    const broken = articleBreaches(orders, articleSubjectForCandidate(actor, RIFLE_SHOT, false));
    expect(broken.map((match) => match.article.id)).toEqual([ARTICLES["no-rifle"].id]);
    expect(articleBreaches(orders, articleSubjectForCandidate(actor, MUSKET_SHOT, false))).toEqual(
      [],
    );
    expect(articleBreaches(orders, articleSubjectForCandidate(actor, null, true))).toEqual([]);
  });
});

/* --------------------------------------------------------------------------
 * T097 — Ability/item heuristics
 *
 * Support actions need their own judgement: a bandage is worth more on a dying
 * soldier than on a healthy one; a buff the ally already carries is redundant;
 * a one-shot item is kit to be rationed; and spending the last Élan can break
 * a soldier's nerve. These tests pin that reasoning both through the pure
 * heuristics and through `chooseTurn`.
 * ------------------------------------------------------------------------ */

const HEAL: UtilityAbilitySpec = {
  id: asAbilityId("surgical-dressing"),
  mpCost: 0,
  chargeTime: 0,
  range: 3,
  power: 80,
  target: "ally",
  effects: [{ kind: "heal", power: 80 }],
};

const HEAL_ITEM: UtilityAbilitySpec = {
  ...HEAL,
  id: asAbilityId("field-dressing-kit"),
  consumable: true,
  charges: 1,
};

const BUFF: UtilityAbilitySpec = {
  id: asAbilityId("form-square"),
  mpCost: 0,
  chargeTime: 0,
  range: 3,
  power: 0,
  target: "ally",
  effects: [{ kind: "condition", conditionId: asConditionId("protect") }],
};

const REVIVE: UtilityAbilitySpec = {
  id: asAbilityId("revive-casualty"),
  mpCost: 0,
  chargeTime: 0,
  range: 2,
  power: 70,
  target: "ally",
  effects: [{ kind: "revive", power: 70 }],
};

const CLEANSE: UtilityAbilitySpec = {
  id: asAbilityId("cleanse-ailment"),
  mpCost: 0,
  chargeTime: 0,
  range: 3,
  power: 0,
  target: "ally",
  effects: [{ kind: "cleanse", conditionId: asConditionId("poison") }],
};

const DEBUFF: UtilityAbilitySpec = {
  id: asAbilityId("delay-the-enemy"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 0,
  target: "enemy",
  effects: [{ kind: "condition", conditionId: asConditionId("slow") }],
};

const STRIKE: UtilityAbilitySpec = {
  id: asAbilityId("free-shot"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
  power: 100,
  effects: [{ kind: "steel", power: 100 }],
};

const COSTLY_STRIKE: UtilityAbilitySpec = {
  ...STRIKE,
  id: asAbilityId("costly-shot"),
  mpCost: 5,
};

/** A battle whose catalogue is the given support orders. */
function supportBattle(
  units: readonly Unit[],
  abilities: readonly UtilityAbilitySpec[],
): BattleState {
  return createBattle(1815, { map: MAP, units, abilities });
}

/**
 * The rich action catalogue to hand the AI: `createBattle` stores only the
 * minimal `ActionSpec`, so target rules and effects are supplied to the
 * planner through {@link UtilityOptions.abilities} (exactly as authored
 * content will).
 */
function supportOptions(...specs: readonly UtilityAbilitySpec[]): {
  abilities: Record<string, UtilityAbilitySpec>;
} {
  const abilities: Record<string, UtilityAbilitySpec> = {};
  for (const spec of specs) abilities[spec.id] = spec;
  return { abilities };
}

const PROTECT_CONDITION = {
  conditionId: asConditionId("protect"),
  duration: 10,
} as const;

describe("classifyAbility (T097)", () => {
  it("recognises the role an order plays", () => {
    expect(classifyAbility(STRIKE).role).toBe("damage");
    expect(classifyAbility(HEAL).role).toBe("heal");
    expect(classifyAbility(REVIVE).role).toBe("revive");
    expect(classifyAbility(BUFF).role).toBe("buff");
    expect(classifyAbility(DEBUFF).role).toBe("debuff");
    expect(classifyAbility(CLEANSE).role).toBe("cleanse");
  });

  it("collects conditions and elements from effects", () => {
    const classification = classifyAbility({
      ...BUFF,
      element: "holy",
      effects: [{ kind: "condition", conditionId: asConditionId("regen") }],
    });
    expect(classification.inflicts).toEqual(["regen"]);
    expect(classification.elements).toEqual(["holy"]);
  });

  it("marks a spent consumable unusable", () => {
    const stocked = classifyAbility(HEAL_ITEM);
    expect(stocked.isConsumable).toBe(true);
    expect(stocked.charges).toBe(1);
    expect(stocked.usable).toBe(true);

    const spent = classifyAbility({ ...HEAL_ITEM, charges: 0 });
    expect(spent.charges).toBe(0);
    expect(spent.usable).toBe(false);
  });

  it("rations scarcer consumables more heavily", () => {
    expect(consumableScarcity(1)).toBeGreaterThan(consumableScarcity(3));
    expect(consumableScarcity(null)).toBe(0);
  });
});

describe("healNeed & effectiveHeal (T097)", () => {
  it("raises urgency as a soldier weakens and caps the restore", () => {
    const healthy = makeUnit(WEAK_ID, coord(0, 0), "company", ENEMY_STATS);
    const hurt = makeUnit(WEAK_ID, coord(0, 0), "company", ENEMY_STATS, { hp: 7 });

    expect(healNeed(healthy).urgency).toBe(0);
    expect(healNeed(hurt).urgency).toBeGreaterThan(50);
    expect(healNeed(hurt).urgency).toBeGreaterThan(healNeed(healthy).urgency);

    expect(effectiveHeal(hurt, 100)).toBe(43); // 50 max − 7 current
    expect(effectiveHeal(healthy, 100)).toBe(0);
    expect(healUrgencyBonus(hurt, 20)).toBeGreaterThan(healUrgencyBonus(healthy, 20));
  });
});

describe("Élan management (T097)", () => {
  it("reports the safe Élan budget above the Shaken threshold", () => {
    const unit = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 15 });
    // ACTOR_STATS has 20 max Élan; the Shaken threshold is 10.
    expect(elanBudget(unit)).toBe(5);
  });

  it("penalises spending that crosses into Shaken or Routed", () => {
    const steady = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 11 });

    expect(elanCostPenalty(steady, 0)).toBe(0);
    expect(projectedMorale(steady, 1)).toBe("shaken");
    expect(elanCostPenalty(steady, 1)).toBe(1 + ELAN_SHAKEN_PENALTY);

    expect(projectedMorale(steady, 11)).toBe("routed");
    expect(elanCostPenalty(steady, 11)).toBe(11 + ELAN_ROUTED_PENALTY);
  });

  it("does not double-penalise an already-shaken soldier", () => {
    const shaken = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 5 });
    expect(projectedMorale(shaken, 2)).toBe("shaken");
    expect(elanCostPenalty(shaken, 2)).toBe(2); // thrift cost only
  });
});

describe("chooseTurn — support heuristics (T097)", () => {
  it("heals the soldier who needs it most", () => {
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS, { hp: 7 }),
        makeUnit(TOUGH_ID, coord(1, 0), "company", ENEMY_STATS),
      ],
      [HEAL],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(HEAL));
    expect(plan.abilityId).toBe(HEAL.id);
    expect(plan.target).toEqual({ kind: "unit", unitId: WEAK_ID });
    expect(plan.score.healing).toBeGreaterThan(0);
    expect(plan.score.healUrgency).toBeGreaterThan(0);
  });

  it("places a fresh buff on an ally", () => {
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, {
          conditions: [PROTECT_CONDITION],
        }),
        makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS),
      ],
      [BUFF],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(BUFF));
    expect(plan.abilityId).toBe(BUFF.id);
    expect(plan.target).toEqual({ kind: "unit", unitId: WEAK_ID });
    expect(plan.score.buffValue).toBeGreaterThan(0);
    expect(plan.score.redundantBuffs).toBe(0);
  });

  it("scores a buff as redundant when the ally already carries it", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const ally = makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS, {
      conditions: [PROTECT_CONDITION],
    });
    const battle = supportBattle([actor, ally], [BUFF]);

    const forecast = forecastAbility(battle, actor, BUFF, { kind: "unit", unitId: WEAK_ID });
    const evaluation = evaluateAbility(battle, BUFF, forecast);
    expect(evaluation.role).toBe("buff");
    expect(evaluation.buffValue).toBe(0);
    expect(evaluation.redundantBuffs).toBe(1);
  });

  it("prefers a renewable heal to an equal one-shot item", () => {
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS, { hp: 7 }),
      ],
      [HEAL, HEAL_ITEM],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(HEAL, HEAL_ITEM));
    expect(plan.abilityId).toBe(HEAL.id);
    expect(plan.score.consumablePenalty).toBe(0);
  });

  it("spends a consumable when it is the only way to treat a wound", () => {
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS, { hp: 7 }),
      ],
      [HEAL_ITEM],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(HEAL_ITEM));
    expect(plan.abilityId).toBe(HEAL_ITEM.id);
    expect(plan.score.consumablePenalty).toBe(consumableScarcity(1));
  });

  it("never orders an out-of-stock consumable", () => {
    const spent: UtilityAbilitySpec = { ...HEAL_ITEM, charges: 0 };
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(0, 1), "company", ENEMY_STATS, { hp: 7 }),
      ],
      [spent],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(spent));
    expect(plan.abilityId).toBeNull();
    expect(plan.commands.some((command) => command.kind === "act")).toBe(false);
  });

  it("avoids an Élan spend that would break the soldier's nerve", () => {
    const battle = supportBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 5 }),
        makeUnit(WEAK_ID, coord(0, 1), "enemy", ENEMY_STATS),
      ],
      [STRIKE, COSTLY_STRIKE],
    );

    const plan = chooseTurn(battle, ACTOR_ID, supportOptions(STRIKE, COSTLY_STRIKE));
    expect(plan.abilityId).toBe(STRIKE.id);
    expect(plan.score.elanPenalty).toBe(0);
  });
});

/* --------------------------------------------------------------------------
 * T098 — Ally auto-battle
 *
 * The controller that decides **who the AI fights for**: the enemy by default,
 * and any company soldier the player delegates. Ownership is a pure per-unit /
 * per-side policy; running a turn plans with `chooseTurn` and commits the
 * commands through `step`, so an auto-battled ally is as replayable as a
 * hand-played one. `runAutoBattle` loops AI-held turns and stops the moment the
 * turn belongs to a player-controlled soldier.
 * ------------------------------------------------------------------------ */

const PLAYER_ID = asUnitId("unit-player");
const AUTO_ALLY_ID = asUnitId("unit-auto-ally");
const FOE_ID = asUnitId("unit-foe");

/** A battle whose opening charge is pinned, so the turn order is exact. */
function tempoBattle(
  units: readonly Unit[],
  initialCharge: Readonly<Record<string, number>>,
  abilities: readonly ActionSpec[] = [MUSKET],
): BattleState {
  return createBattle(1815, { map: MAP, units, abilities, initialCharge });
}

describe("control policy (T098)", () => {
  const playerSoldier = makeUnit(PLAYER_ID, coord(0, 0), "company", ACTOR_STATS);
  const autoSoldier = makeUnit(AUTO_ALLY_ID, coord(1, 0), "company", ACTOR_STATS);
  const foe = makeUnit(FOE_ID, coord(0, 4), "enemy", ENEMY_STATS);

  it("leaves the company to the player and the enemy to the AI by default", () => {
    expect(controlOwnerOf(playerSoldier)).toBe("player");
    expect(isPlayerControlled(playerSoldier)).toBe(true);
    expect(isAiControlled(playerSoldier)).toBe(false);
    expect(controlOwnerOf(foe)).toBe("ai");
    expect(isAiControlled(foe)).toBe(true);
  });

  it("hands named allies to the AI without touching the rest of the company", () => {
    const policy = autoBattleAllies(DEFAULT_CONTROL_POLICY, [AUTO_ALLY_ID]);
    expect(isAiControlled(autoSoldier, policy)).toBe(true);
    expect(isPlayerControlled(playerSoldier, policy)).toBe(true);
    expect(isAiControlled(foe, policy)).toBe(true); // enemies stay AI-held
    // The default policy was not mutated.
    expect(DEFAULT_CONTROL_POLICY.units[AUTO_ALLY_ID]).toBeUndefined();
  });

  it("can hand the whole company to the AI", () => {
    const policy = autoBattleAllies(DEFAULT_CONTROL_POLICY, "all");
    expect(controlOwnerOf(playerSoldier, policy)).toBe("ai");
    expect(controlOwnerOf(autoSoldier, policy)).toBe("ai");
  });

  it("resolves a per-soldier override over the side default", () => {
    const policy = makeControlPolicy({ sides: { company: "ai" } });
    expect(controlOwnerOf(playerSoldier, policy)).toBe("ai");

    const lead = withUnitControl(policy, PLAYER_ID, "player");
    expect(controlOwnerOf(playerSoldier, lead)).toBe("player");
    expect(controlOwnerOf(autoSoldier, lead)).toBe("ai");
    expect(policy.units[PLAYER_ID]).toBeUndefined();
  });

  it("changes a whole side with withSideControl", () => {
    const policy = withSideControl(DEFAULT_CONTROL_POLICY, "enemy", "player");
    expect(isPlayerControlled(foe, policy)).toBe(true);
  });
});

describe("runAutoTurn (T098)", () => {
  it("takes an AI-controlled ally's turn and targets the enemy", () => {
    const battle = tempoBattle(
      [
        makeUnit(AUTO_ALLY_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(FOE_ID, coord(0, 1), "enemy", ENEMY_STATS),
        makeUnit(PLAYER_ID, coord(4, 4), "company", ACTOR_STATS),
      ],
      { [AUTO_ALLY_ID]: 100 },
    );
    expect(battle.currentActorId).toBe(AUTO_ALLY_ID);

    const before = JSON.stringify(battle);
    const turn = runAutoTurn(battle, AUTO_ALLY_ID);

    expect(turn.rejection).toBeNull();
    expect(turn.commands.length).toBeGreaterThan(0);
    // The ally takes the enemy as its mark, not a friendly soldier.
    expect(turn.plan.target).toEqual({ kind: "unit", unitId: FOE_ID });
    expect(
      turn.events.some((event) => event.kind === "abilityUsed" && event.targetId === FOE_ID),
    ).toBe(true);
    // The turn closed and advanced Orders Tempo.
    expect(
      turn.events.some((event) => event.kind === "turnEnded" && event.unitId === AUTO_ALLY_ID),
    ).toBe(true);
    // Purity: the input battle is untouched.
    expect(JSON.stringify(battle)).toBe(before);
    expect(turn.state.tempo.tick).toBeGreaterThan(battle.tempo.tick);
  });

  it("refuses a turn that is not the soldier's", () => {
    const battle = tempoBattle(
      [
        makeUnit(PLAYER_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(FOE_ID, coord(0, 4), "enemy", ENEMY_STATS),
      ],
      { [PLAYER_ID]: 100 },
    );
    expect(() => runAutoTurn(battle, FOE_ID)).toThrow(AutoBattleError);
    expect(() => runAutoTurn(battle, asUnitId("ghost"))).toThrow(AutoBattleError);
  });
});

describe("runAutoBattle (T098)", () => {
  it("runs AI-held turns and stops at the player's soldier", () => {
    const battle = tempoBattle(
      [
        makeUnit(FOE_ID, coord(0, 0), "enemy", { ...ENEMY_STATS, spd: 10 }),
        makeUnit(PLAYER_ID, coord(4, 4), "company", { ...ACTOR_STATS, spd: 30 }),
        makeUnit(AUTO_ALLY_ID, coord(2, 2), "company", ACTOR_STATS),
      ],
      { [FOE_ID]: 100, [PLAYER_ID]: 99 },
    );
    expect(battle.currentActorId).toBe(FOE_ID);

    const run = runAutoBattle(battle);

    expect(run.stop).toBe("player-turn");
    expect(run.nextActorId).toBe(PLAYER_ID);
    expect(run.turns).toHaveLength(1);
    expect(run.turns[0]?.unitId).toBe(FOE_ID);
    // Opening events are included even when the player acts next.
    expect(run.events.some((event) => event.kind === "battleStarted")).toBe(true);
  });

  it("auto-battles a delegated ally", () => {
    const battle = tempoBattle(
      [
        makeUnit(AUTO_ALLY_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(FOE_ID, coord(0, 1), "enemy", ENEMY_STATS),
        makeUnit(PLAYER_ID, coord(4, 4), "company", { ...ACTOR_STATS, spd: 42 }),
      ],
      { [AUTO_ALLY_ID]: 100, [PLAYER_ID]: 99 },
    );

    const run = runAutoBattle(battle, {
      policy: autoBattleAllies(DEFAULT_CONTROL_POLICY, [AUTO_ALLY_ID]),
    });

    expect(run.stop).toBe("player-turn");
    expect(run.nextActorId).toBe(PLAYER_ID);
    expect(run.turns.map((turn) => turn.unitId)).toContain(AUTO_ALLY_ID);
    const allyTurn = run.turns.find((turn) => turn.unitId === AUTO_ALLY_ID);
    expect(allyTurn?.plan.target).toEqual({ kind: "unit", unitId: FOE_ID });
    expect(
      run.events.some((event) => event.kind === "abilityUsed" && event.targetId === FOE_ID),
    ).toBe(true);
  });

  it("returns control immediately when the player acts first", () => {
    const battle = tempoBattle(
      [
        makeUnit(PLAYER_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(FOE_ID, coord(0, 4), "enemy", ENEMY_STATS),
      ],
      { [PLAYER_ID]: 100 },
    );

    const run = runAutoBattle(battle);

    expect(run.stop).toBe("player-turn");
    expect(run.turns).toHaveLength(0);
    expect(run.nextActorId).toBe(PLAYER_ID);
    expect(run.state.currentActorId).toBe(PLAYER_ID);
  });

  it("caps a full auto-battle at maxTurns", () => {
    const battle = tempoBattle(
      [makeUnit(AUTO_ALLY_ID, coord(0, 0), "company", { ...ACTOR_STATS, spd: 1 })],
      { [AUTO_ALLY_ID]: 100 },
    );

    const run = runAutoBattle(battle, {
      policy: autoBattleAllies(DEFAULT_CONTROL_POLICY, "all"),
      maxTurns: 3,
    });

    expect(run.stop).toBe("limit");
    expect(run.turns).toHaveLength(3);
  });

  it("is deterministic across identical battles", () => {
    const build = (): BattleState =>
      tempoBattle(
        [
          makeUnit(FOE_ID, coord(0, 0), "enemy", ENEMY_STATS),
          makeUnit(AUTO_ALLY_ID, coord(0, 3), "company", ACTOR_STATS),
          makeUnit(PLAYER_ID, coord(4, 4), "company", { ...ACTOR_STATS, spd: 42 }),
        ],
        { [FOE_ID]: 100 },
      );

    const options = { policy: autoBattleAllies(DEFAULT_CONTROL_POLICY, "all"), maxTurns: 40 };
    const first = runAutoBattle(build(), options);
    const second = runAutoBattle(build(), options);

    expect(JSON.stringify(second.state)).toBe(JSON.stringify(first.state));
    expect(JSON.stringify(second.events)).toBe(JSON.stringify(first.events));
    expect(second.stop).toBe(first.stop);
  });

  it("rejects a malformed turn cap", () => {
    const battle = tempoBattle([makeUnit(PLAYER_ID, coord(0, 0), "company", ACTOR_STATS)], {
      [PLAYER_ID]: 100,
    });
    expect(() => runAutoBattle(battle, { maxTurns: -1 })).toThrow(AutoBattleError);
  });
});

/* --------------------------------------------------------------------------
 * T099 — Difficulty tiers + decision budget
 *
 * Difficulty is a data-driven policy over the T095 scorer: an **aggression**
 * axis bends the utility weights, a seeded **mistake** roll makes a soldier
 * take a worse (but still legal) plan, and a per-tier search limit keeps one
 * decision inside the frame budget. The roll is derived from the battle seed,
 * so the same battle and command log always replay identically.
 * ------------------------------------------------------------------------ */

const FLAWLESS = makeDifficulty({ id: "flawless", aggression: 50, mistakeChance: 0 });
const CLUMSY = makeDifficulty({ id: "clumsy", aggression: 50, mistakeChance: 1, mistakeDepth: 1 });

/** A four-strong skirmish used by the difficulty tests. */
function difficultyBattle(): BattleState {
  return makeBattle([
    makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
    makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
    makeUnit(TOUGH_ID, coord(2, 2), "enemy", ENEMY_STATS),
    makeUnit(FAR_ID, coord(7, 7), "enemy", ENEMY_STATS),
  ]);
}

describe("difficulty tiers (T099)", () => {
  it("resolves a named tier and defaults to regular", () => {
    expect(DEFAULT_DIFFICULTY).toBe("regular");
    expect(resolveDifficulty()).toBe(DIFFICULTY_TIERS.regular);
    expect(resolveDifficulty("elite")).toBe(DIFFICULTY_TIERS.elite);
    expect(resolveDifficulty("recruit").aggression).toBeLessThan(
      DIFFICULTY_TIERS.regular.aggression,
    );
  });

  it("clamps a bespoke definition into a sane range", () => {
    const custom = makeDifficulty({
      id: "wild",
      aggression: 500,
      mistakeChance: 2,
      mistakeDepth: 0,
      searchLimit: 0,
    });
    expect(custom.aggression).toBe(100);
    expect(custom.mistakeChance).toBe(1);
    expect(custom.mistakeDepth).toBe(1);
    expect(custom.searchLimit).toBe(1);
    expect(resolveDifficulty(custom)).toBe(custom);
  });

  it("scales aggression into the utility weights", () => {
    const recruit = difficultyWeights("recruit");
    const elite = difficultyWeights("elite");

    expect(elite.kill).toBeGreaterThan(recruit.kill);
    expect(elite.threat).toBeGreaterThanOrEqual(recruit.threat);
    expect(elite.advance).toBeGreaterThan(recruit.advance);
    // A cautious tier values its skin and its ground more.
    expect(recruit.exposure).toBeGreaterThanOrEqual(elite.exposure);
    expect(recruit.brace).toBeGreaterThan(elite.brace);
  });

  it("composes over an authored troop temperament", () => {
    const base = weightsFromProfile(AI_PROFILES.aggressive);
    const tuned = difficultyWeights("veteran", base);
    expect(tuned.kill).toBe(base.kill + Math.round(15 * 0.75));
    expect(tuned.damage).toBe(base.damage);
  });

  it("derives a deterministic, tier-and-unit specific mistake stream", () => {
    const battle = difficultyBattle();

    const seed = difficultySeed(battle, ACTOR_ID, "regular");
    expect(seed).toBe(difficultySeed(battle, ACTOR_ID, "regular"));
    expect(seed).not.toBe(difficultySeed(battle, ACTOR_ID, "elite"));
    expect(seed).not.toBe(difficultySeed(battle, WEAK_ID, "regular"));

    const first = createDifficultyRng(battle, ACTOR_ID, "regular");
    const second = createDifficultyRng(battle, ACTOR_ID, "regular");
    const third = createDifficultyRng(battle, ACTOR_ID, "elite");
    expect([first.nextInt(1000), first.nextInt(1000)]).toEqual([
      second.nextInt(1000),
      second.nextInt(1000),
    ]);
    expect([third.nextInt(1000), third.nextInt(1000)]).not.toEqual([
      second.nextInt(1000),
      second.nextInt(1000),
    ]);
  });

  it("never blunders when mistakes are off and always when maxed", () => {
    const battle = difficultyBattle();

    const flawless = createDifficultyRng(battle, ACTOR_ID, FLAWLESS);
    for (let i = 0; i < 25; i++) {
      expect(rollBlunder(flawless, FLAWLESS)).toEqual({ blundered: false, rank: 0 });
    }

    const clumsy = createDifficultyRng(battle, ACTOR_ID, CLUMSY);
    for (let i = 0; i < 25; i++) {
      const roll = rollBlunder(clumsy, CLUMSY);
      expect(roll.blundered).toBe(true);
      expect(roll.rank).toBeGreaterThanOrEqual(1);
      expect(roll.rank).toBeLessThanOrEqual(1);
    }
  });

  it("is pure and deterministic under every tier", () => {
    const battle = difficultyBattle();
    const before = JSON.stringify(battle);

    for (const tier of ["recruit", "regular", "veteran", "elite"] as const) {
      const first = chooseTurnWithDifficulty(battle, ACTOR_ID, tier);
      const second = chooseTurnWithDifficulty(battle, ACTOR_ID, tier);
      expect(second).toEqual(first);

      let working = battle;
      for (const command of first.commands) {
        const result = step(working, command);
        expect(result.rejection).toBeUndefined();
        working = result.state;
      }
    }

    expect(JSON.stringify(battle)).toBe(before);
  });

  it("still fights for the objective rather than freezing", () => {
    const battle = difficultyBattle();
    const plan = chooseTurnWithDifficulty(battle, ACTOR_ID, "elite");
    expect(plan.abilityId).not.toBeNull();
    expect(plan.target).not.toBeNull();
    expect(plan.difficulty.tier).toBe("elite");
    expect(plan.difficulty.blundered).toBe(false);
    expect(plan.difficulty.rank).toBe(0);
  });

  it("takes a worse but still legal plan on a forced blunder", () => {
    const battle = difficultyBattle();
    const best = chooseTurnWithDifficulty(battle, ACTOR_ID, FLAWLESS);
    const blunder = chooseTurnWithDifficulty(battle, ACTOR_ID, CLUMSY);

    expect(best.difficulty.blundered).toBe(false);
    expect(blunder.difficulty.blundered).toBe(true);
    expect(blunder.difficulty.rank).toBe(1);
    // Identical weights, so the second-ranked plan cannot score higher.
    expect(blunder.score.total).toBeLessThanOrEqual(best.score.total);

    let working = battle;
    for (const command of blunder.commands) {
      const result = step(working, command);
      expect(result.rejection).toBeUndefined();
      working = result.state;
    }
  });

  it("bounds the search with the tier's destination limit", () => {
    const battle = difficultyBattle();
    const wide = chooseTurnWithDifficulty(
      battle,
      ACTOR_ID,
      makeDifficulty({ id: "wide", mistakeChance: 0, searchLimit: 64 }),
    );
    const narrow = chooseTurnWithDifficulty(
      battle,
      ACTOR_ID,
      makeDifficulty({ id: "narrow", mistakeChance: 0, searchLimit: 2 }),
    );

    expect(narrow.considered).toBeLessThan(wide.considered);
    expect(narrow.difficulty.searchLimit).toBe(2);
    expect(narrow.difficulty.considered).toBe(narrow.considered);
  });

  it("keeps a typical decision inside the frame budget", () => {
    const battle = makeBattle(
      [
        makeUnit(asUnitId("c1"), coord(0, 0), "company", ACTOR_STATS),
        makeUnit(asUnitId("c2"), coord(1, 1), "company", ACTOR_STATS),
        makeUnit(asUnitId("c3"), coord(2, 2), "company", ACTOR_STATS),
        makeUnit(asUnitId("e1"), coord(6, 6), "enemy", ENEMY_STATS),
        makeUnit(asUnitId("e2"), coord(7, 5), "enemy", ENEMY_STATS),
        makeUnit(asUnitId("e3"), coord(5, 7), "enemy", ENEMY_STATS),
      ],
      [MUSKET, BAYONET, CANISTER],
    );

    // Warm the JIT before timing, then average many identical decisions.
    chooseTurnWithDifficulty(battle, asUnitId("c1"), "elite");
    const runs = 40;
    const start = performance.now();
    for (let i = 0; i < runs; i++) {
      chooseTurnWithDifficulty(battle, asUnitId("c1"), "elite");
    }
    const perDecision = (performance.now() - start) / runs;

    expect(perDecision).toBeLessThan(DECISION_BUDGET_MS);
  });
});

/* --------------------------------------------------------------------------
 * T132 — Naive deterministic AI fallback
 *
 * Pins the small, inspectable policy the peer review asked for (L15): provoke,
 * best strike in range, weakest reachable foe, advance, wait. It consumes no
 * randomness, never mutates the battle, and emits the same `[move?] + act|wait`
 * command shapes the utility AI does.
 * ------------------------------------------------------------------------ */

const PROVOKER_ID = asUnitId("unit-provoker");

describe("naive Ai", () => {
  it("returns a fully deterministic plan and never mutates the battle", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
    ]);
    const before = JSON.stringify(battle);

    const first = chooseNaiveTurn(battle, ACTOR_ID);
    const second = chooseNaiveTurn(battle, ACTOR_ID);
    expect(second).toEqual(first);
    expect(JSON.stringify(battle)).toBe(before);
  });

  it("offers only the documented intents", () => {
    expect(NAIVE_INTENTS).toEqual(["attack", "advance", "wait"]);
  });

  it("strikes the provoker when one is given", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
      makeUnit(PROVOKER_ID, coord(2, 2), "enemy", ENEMY_STATS),
    ]);

    const plan = chooseNaiveTurn(battle, ACTOR_ID, { provokedBy: PROVOKER_ID });
    expect(plan.intent).toBe("attack");
    expect(plan.target).toMatchObject({ kind: "unit", unitId: PROVOKER_ID });
  });

  it("infers the provoker from a condition's source", () => {
    // The condition must not bar the turn: **Stunned** pins the soldier in place
    // (`blocksMove`/`blocksAct`), and T176 makes the engine honour that, so the
    // provocation is carried by **Bleeding** instead.
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, {
        conditions: [{ conditionId: asConditionId("poison"), duration: 8, sourceId: WEAK_ID }],
      }),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS),
      makeUnit(TOUGH_ID, coord(2, 2), "enemy", ENEMY_STATS),
    ]);

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.target).toMatchObject({ kind: "unit", unitId: WEAK_ID });
  });

  it("uses the best affordable action already in range before moving", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
      makeUnit(TOUGH_ID, coord(2, 2), "enemy", ENEMY_STATS, { hp: 50 }),
    ]);

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.intent).toBe("attack");
    expect(plan.moveCost).toBe(0);
    expect(plan.commands.map((command) => command.kind)).toEqual(["act"]);
    // Lethal first, then the weakest of the two.
    expect(plan.target).toMatchObject({ kind: "unit", unitId: WEAK_ID });
  });

  it("marches to the weakest reachable foe when nobody is in reach", () => {
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(TOUGH_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 50 }),
        makeUnit(WEAK_ID, coord(2, 2), "enemy", ENEMY_STATS, { hp: 10 }),
      ],
      [BAYONET],
    );

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.intent).toBe("attack");
    expect(plan.moveCost).toBeGreaterThan(0);
    expect(plan.commands.map((command) => command.kind)).toEqual(["move", "act"]);
    expect(plan.target).toMatchObject({ kind: "unit", unitId: WEAK_ID });
  });

  it("advances toward the nearest foe when no order can reach", () => {
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(FAR_ID, coord(7, 7), "enemy", ENEMY_STATS),
      ],
      [BAYONET],
    );

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.intent).toBe("advance");
    expect(plan.abilityId).toBeNull();
    expect(plan.commands.map((command) => command.kind)).toEqual(["move", "wait"]);
    expect(plan.destination).not.toEqual(coord(0, 0));
  });

  it("waits when there is no foe to fight", () => {
    const battle = makeBattle([makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS)]);
    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.intent).toBe("wait");
    expect(plan.commands).toEqual([{ kind: "wait", unitId: ACTOR_ID }]);
  });

  it("never spends Élan it does not have", () => {
    const expensive: ActionSpec = { ...MUSKET, mpCost: 10 };
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { mp: 0 }),
        makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS),
      ],
      [expensive],
    );

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    expect(plan.commands.some((command) => command.kind === "act")).toBe(false);
  });

  it("emits the same command shapes as the utility AI and the engine accepts them", () => {
    const battle = makeBattle(
      [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
        makeUnit(WEAK_ID, coord(4, 4), "enemy", ENEMY_STATS),
      ],
      [MUSKET],
    );

    const plan = chooseNaiveTurn(battle, ACTOR_ID);
    const utility = chooseTurn(battle, ACTOR_ID);
    const allowed = new Set(["move", "act", "wait", "hold"]);
    expect(plan.commands.every((command) => allowed.has(command.kind))).toBe(true);
    expect(utility.commands.every((command) => allowed.has(command.kind))).toBe(true);
    expect(plan.commands.map((command) => command.kind)).toEqual(["move", "act"]);

    // The utility AI emits a standalone `move` plus a plain `act` (no folded
    // T124 `move` clause); the naive fallback must match that shape.
    const act = plan.commands.find((command) => command.kind === "act");
    expect(act?.kind).toBe("act");
    if (act?.kind === "act") expect(act.move).toBeUndefined();

    let working = battle;
    for (const command of plan.commands) {
      const result = step(working, command);
      expect(result.rejection).toBeUndefined();
      working = result.state;
    }
  });

  it("exposes the first order of the plan for one-step loops", () => {
    const battle = makeBattle([
      makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS),
      makeUnit(WEAK_ID, coord(2, 0), "enemy", ENEMY_STATS, { hp: 10 }),
    ]);

    expect(chooseNaiveCommand(battle, ACTOR_ID)).toEqual(
      chooseNaiveTurn(battle, ACTOR_ID).commands[0],
    );
  });

  it("throws when the soldier is not deployed or is out of action", () => {
    const battle = makeBattle([makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS)]);
    expect(() => chooseNaiveTurn(battle, asUnitId("ghost"))).toThrow(NaiveAiError);

    const down = makeBattle([makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { hp: 0 })]);
    expect(() => chooseNaiveTurn(down, ACTOR_ID)).toThrow(NaiveAiError);
  });
});

/* --------------------------------------------------------------------------
 * T181 — the AI spends its Honour
 *
 * The AI enumerated only `state.abilities`, so an AI-held soldier banked Honour
 * from its lawful knockouts (T175) that it could never spend, and the headless
 * sweeps never saw a Volley. These tests pin both Honour orders in the plan and
 * the sameness of the command shape the engine accepts.
 * ------------------------------------------------------------------------ */

describe("the AI's Honour orders (T181)", () => {
  const MASSED_VOLLEY: VolleySpec = {
    id: asAbilityId("massed-volley"),
    mpCost: 0,
    chargeTime: 0,
    range: 4,
    power: 60,
    target: "enemy",
    effects: [{ kind: "steel", power: 60 }],
  };
  const OLD_GUARD: GuardSortieSpec = {
    id: asAbilityId("old-guard"),
    guardSortieId: asGuardSortieId("old-guard"),
    mpCost: 0,
    chargeTime: 0,
    range: 1,
    power: 0,
    target: "enemy",
    aoeShape: "field",
    aoeSize: 0,
    hitRate: 100,
    effects: [{ kind: "steel", power: 40 }],
  };

  /** A battle with one Honour order available to the actor. */
  function honourBattle(options: {
    readonly honour: number;
    readonly volleys?: readonly VolleySpec[];
    readonly formations?: readonly GuardSortieSpec[];
    readonly unlocked?: readonly string[];
    readonly orders?: ReturnType<typeof createBattleOrders>;
  }): BattleState {
    const field = createArticlesField(asRegionId("blackwood"));
    return createBattle(1815, {
      map: MAP,
      units: [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, { judgePoints: options.honour }),
        makeUnit(WEAK_ID, coord(3, 0), "enemy", { ...ENEMY_STATS, hp: 12, spd: 0 }),
      ],
      abilities: [MUSKET, BAYONET],
      volleys: options.volleys ?? [],
      guardSorties: options.formations ?? [],
      rules: {
        field,
        orders: options.orders ?? createBattleOrders([]),
        unlockedGuardSorties: (options.unlocked ?? []).map((id) => asGuardSortieId(id)),
      },
    });
  }

  it("opens a Volley rather than a plain shot when it holds Honour", () => {
    const battle = honourBattle({ honour: 3, volleys: [MASSED_VOLLEY] });
    const plan = chooseTurn(battle, ACTOR_ID);

    expect(plan.commands.map((command) => command.kind)).toContain("volley");
    const volley = plan.commands.find((command) => command.kind === "volley");
    if (volley?.kind !== "volley") throw new Error("expected a volley command");
    // D23 — more Honour is strictly more damage, so the AI commits the pool.
    expect(volley.honour).toBe(3);
    // The engine accepts exactly what the plan issues.
    expect(step(battle, volley).rejection).toBeUndefined();
  });

  it("offers a formation when the pool is full and the story allows it", () => {
    const battle = honourBattle({
      honour: GUARD_SORTIE_COST,
      formations: [OLD_GUARD],
      unlocked: ["old-guard"],
    });
    // The formation is in the candidate set; a formation is whole-field, so it
    // is scored against the entire hostile line rather than a chosen target.
    const offered = honourOrderCandidates(battle, battle.units[0]!, battle.units[0]!.at);
    expect(offered.map((entry) => entry.order.kind)).toEqual(["guardSortie"]);
  });

  it("calls a formation when it is the only order the soldier has", () => {
    const formationsOnly = createBattle(1815, {
      map: MAP,
      units: [
        makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, {
          judgePoints: GUARD_SORTIE_COST,
        }),
        makeUnit(WEAK_ID, coord(3, 0), "enemy", { ...ENEMY_STATS, hp: 12, spd: 0 }),
      ],
      guardSorties: [OLD_GUARD],
      rules: {
        field: createArticlesField(asRegionId("blackwood")),
        orders: createBattleOrders([]),
        unlockedGuardSorties: [asGuardSortieId("old-guard")],
      },
    });
    const plan = chooseTurn(formationsOnly, ACTOR_ID);
    expect(plan.commands.map((command) => command.kind)).toContain("guardSortie");
    expect(step(formationsOnly, plan.commands[0]!).rejection).toBeUndefined();
  });

  it("never calls a formation the story has not unlocked", () => {
    const battle = honourBattle({
      honour: GUARD_SORTIE_COST,
      formations: [OLD_GUARD],
      unlocked: [],
    });
    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.commands.map((command) => command.kind)).not.toContain("guardSortie");
  });

  it("ignores the Honour orders with an empty pool", () => {
    const battle = honourBattle({ honour: 0, volleys: [MASSED_VOLLEY] });
    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.commands.map((command) => command.kind)).not.toContain("volley");
  });

  it("refuses a Volley that would break a forbidding Article", () => {
    const posting = createBattleOrders([ARTICLES["no-fire"] as never]);
    // The volley strikes with Steel and carries no element, so it breaches
    // nothing — but the same test with a fire-element volley must be filtered.
    const flaming: VolleySpec = {
      ...MASSED_VOLLEY,
      effects: [{ kind: "steel", power: 60, element: "fire" }],
    };
    const battle = honourBattle({ honour: 3, volleys: [flaming], orders: posting });
    const plan = chooseTurn(battle, ACTOR_ID);
    expect(plan.commands.map((command) => command.kind)).not.toContain("volley");
  });

  it("lets a commissioned soldier break the Article with a Volley", () => {
    const flaming: VolleySpec = {
      ...MASSED_VOLLEY,
      effects: [{ kind: "steel", power: 60, element: "fire" }],
    };
    const battle = honourBattle({
      honour: 3,
      volleys: [flaming],
      orders: createBattleOrders([ARTICLES["no-fire"] as never]),
    });
    const plan = chooseTurn(battle, ACTOR_ID, { commissions: [commission(ACTOR_ID)] });
    expect(plan.commands.map((command) => command.kind)).toContain("volley");
  });

  it("keeps the same plan for the same battle (deterministic)", () => {
    const battle = honourBattle({ honour: 3, volleys: [MASSED_VOLLEY] });
    expect(chooseTurn(battle, ACTOR_ID)).toEqual(chooseTurn(battle, ACTOR_ID));
  });
});

/* --------------------------------------------------------------------------
 * T229 — the AI only orders what the soldier actually knows
 * ------------------------------------------------------------------------ */

describe("action loadouts (T229)", () => {
  it("never plans an action outside the soldier's own list", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS, {
      actionIds: [BAYONET.id],
    });
    const foe = makeUnit(WEAK_ID, coord(1, 0), "enemy", ENEMY_STATS);
    const battle = makeBattle([actor, foe], [MUSKET, BAYONET]);
    const plan = chooseTurn({ ...battle, currentActorId: actor.id }, actor.id);
    expect(plan.abilityId).not.toBe(MUSKET.id);
  });

  it("does not count an exposure the hostile cannot actually order", () => {
    const actor = makeUnit(ACTOR_ID, coord(0, 0), "company", ACTOR_STATS);
    const armed = makeUnit(WEAK_ID, coord(5, 0), "enemy", ENEMY_STATS, {
      actionIds: [BAYONET.id],
    });
    const restricted = makeBattle([actor, armed], [MUSKET, BAYONET]);
    expect(exposureAt(restricted, actor, coord(0, 0))).toBe(0);

    // The same hostile with the whole catalogue in reach threatens the tile.
    const openFoe = makeUnit(WEAK_ID, coord(5, 0), "enemy", ENEMY_STATS);
    const open = makeBattle([actor, openFoe], [MUSKET, BAYONET]);
    expect(exposureAt(open, actor, coord(0, 0))).toBeGreaterThan(0);
  });
});
