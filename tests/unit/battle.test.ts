import { describe, expect, it } from "vitest";

import { coord, type Coord } from "../../src/engine/grid";
import { isBattleEvent, type BattleEvent } from "../../src/engine/events";
import {
  BattleSetupError,
  TURN_UPKEEP_PHASES,
  battleSpeedOf,
  effectiveSpeed,
  advanceToDecision,
  applyCommand,
  beginBattle,
  createBattle,
  findUnit,
  runTurnUpkeep,
  step,
  validateCommand,
  type BattleSetup,
  type BattleState,
} from "../../src/engine/battle";
import { buildActionCatalogue, type ActionSpec } from "../../src/engine/actions/resolve";
import type { Command } from "../../src/engine/commands";
import {
  asAbilityId,
  asArticleId,
  asConditionId,
  asGeneralOrderId,
  asGuardSortieId,
  asPostId,
  asRegionId,
  asUnitId,
  type UnitId,
} from "../../src/engine/ids";
import { deserializeBattleState, serializeBattleState } from "../../src/engine/serialize";
import { createBattleOrders, type OrderCard } from "../../src/engine/actions/orders";
import { createProvost } from "../../src/engine/provost";
import type { GeneralOrder } from "../../src/engine/rules/generalOrders";
import {
  createArticlesField,
  createFieldOrders,
  createNoMansLand,
} from "../../src/engine/rules/noMansLand";
import { ARTICLE_LIST } from "../../src/data/articles";
import { createTerrainMap } from "../../src/engine/terrain";
import {
  TEMPO_THRESHOLD,
  chargeOf,
  createOrdersTempo,
  previewTurns,
  speedLookup,
} from "../../src/engine/turn";
import {
  createUnit,
  withHp,
  withMp,
  withPosition,
  type Unit,
  type UnitInit,
} from "../../src/engine/unit";
import type { Objective } from "../../src/engine/objectives";
import { applyCondition, hasActiveCondition } from "../../src/engine/rules/conditions";
import type { ActiveCondition } from "../../src/engine/unit";
import type { StatBlock } from "../../src/data/schema";

/* --------------------------------------------------------------------------
 * T022 — Battle create/step
 *
 * These tests pin the task's "done when":
 *   - `createBattle(seed, setup)` builds a deterministic, validated battle and
 *     hands the first Orders Tempo turn to the fastest soldier;
 *   - `step(state, command)` returns a new state plus ordered events, running
 *     one turn per command; and
 *   - an **invalid command is rejected without mutation** — same state object,
 *     no events, a populated rejection reason.
 * They also pin the guarantees later phases lean on: purity, deterministic
 * replay from a seed, and JSON-serialisable state/events.
 * ------------------------------------------------------------------------ */

const FAST = asUnitId("unit-fast");
const SLOW = asUnitId("unit-slow");

const BASE_STATS: StatBlock = {
  hp: 60,
  mp: 20,
  atk: 12,
  def: 8,
  mag: 4,
  res: 6,
  spd: 10,
  move: 4,
  jump: 2,
};

const MAP = createTerrainMap(6, 4, "field");

function makeUnit(id: UnitId, at: Coord, overrides: Partial<UnitInit> = {}): Unit {
  return createUnit({
    id,
    name: `Soldier ${id}`,
    power: "france",
    postId: asPostId("fusilier"),
    level: 1,
    at,
    stats: { ...BASE_STATS },
    ...overrides,
  });
}

function makeSetup(units: readonly Unit[] = defaultUnits()): BattleSetup {
  return { map: MAP, units };
}

/* Actions used by the T024 pipeline tests. `mpCost`/`chargeTime` are the only
 * numbers the pipeline reads; range/power are carried for T028/T041. */
const INSTANT_ACTION: ActionSpec = {
  id: asAbilityId("rifle-volley"),
  mpCost: 5,
  chargeTime: 0,
  range: 5,
  power: 100,
};
const SHORT_CHARGE: ActionSpec = {
  id: asAbilityId("case-shot"),
  mpCost: 3,
  chargeTime: 2,
  range: 4,
  power: 80,
};
const LONG_CHARGE: ActionSpec = {
  id: asAbilityId("grand-battery"),
  mpCost: 0,
  chargeTime: 10,
  range: 8,
  power: 120,
};

function makeActionSetup(
  abilities: readonly ActionSpec[],
  units: readonly Unit[] = defaultUnits(),
): BattleSetup {
  return { map: MAP, units, abilities };
}

/** An `act` command from the current actor at `abilityId` (defaults to self). */
function actCommand(state: BattleState, abilityId = INSTANT_ACTION.id): Command {
  return {
    kind: "act",
    unitId: state.currentActorId as UnitId,
    abilityId,
    target: { kind: "self" },
  };
}

function defaultUnits(): Unit[] {
  return [
    makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 30 } }),
    makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 10 } }),
  ];
}

/** A `wait` order for whichever soldier currently holds the turn. */
function wait(state: BattleState, unitId: UnitId = state.currentActorId as UnitId): Command {
  return { kind: "wait", unitId };
}

/** Step `count` waits, returning the final state and every event emitted. */
function waitThrough(
  start: BattleState,
  count: number,
): { state: BattleState; events: BattleEvent[] } {
  let state = start;
  const events: BattleEvent[] = [];
  for (let i = 0; i < count; i++) {
    const actor = state.currentActorId;
    if (actor === null) break;
    const result = step(state, wait(state, actor));
    state = result.state;
    events.push(...result.events);
  }
  return { state, events };
}

/** The `turnStarted` actors from an event stream, in order. */
function startedActors(events: readonly BattleEvent[]): UnitId[] {
  return events.flatMap((event) => (event.kind === "turnStarted" ? [event.unitId] : []));
}

/* --------------------------------------------------------------------------
 * createBattle
 * ------------------------------------------------------------------------ */

describe("createBattle — construction", () => {
  it("deploys every soldier and gives the first turn to the fastest", () => {
    const state = createBattle(1815, makeSetup());

    expect(state.seed).toBe(1815);
    expect(state.phase).toBe("active");
    expect(state.outcome).toBeNull();
    expect(state.started).toBe(false);
    expect(state.units.map((unit) => unit.id)).toEqual([FAST, SLOW]);
    expect(state.tempo.entries.map((entry) => entry.unitId)).toEqual([FAST, SLOW]);
    expect(state.currentActorId).toBe(FAST);
    // Speed 30 reaches the threshold of 100 on tick 4.
    expect(state.tempo.tick).toBe(4);
    expect(state.tempo.threshold).toBe(TEMPO_THRESHOLD);
  });

  it("honours a custom threshold and starting charge", () => {
    const state = createBattle(1, {
      ...makeSetup(),
      threshold: 40,
      initialCharge: { [SLOW]: 40 },
    });
    expect(state.tempo.threshold).toBe(40);
    // The pre-charged slow soldier is ready immediately on tick 0.
    expect(state.currentActorId).toBe(SLOW);
    expect(state.tempo.tick).toBe(0);
  });

  it("leaves no actor when nobody can charge", () => {
    const still = [
      makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 0 } }),
      makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 0 } }),
    ];
    const state = createBattle(1, makeSetup(still));
    expect(state.currentActorId).toBeNull();
  });

  it("is deterministic for a seed", () => {
    expect(JSON.stringify(createBattle("waterloo", makeSetup()))).toBe(
      JSON.stringify(createBattle("waterloo", makeSetup())),
    );
  });

  it("does not mutate the authored setup", () => {
    const setup = makeSetup();
    const before = JSON.stringify(setup);
    createBattle(7, setup);
    expect(JSON.stringify(setup)).toBe(before);
  });
});

describe("createBattle — validation", () => {
  it("rejects an empty roster", () => {
    expect(() => createBattle(1, makeSetup([]))).toThrow(BattleSetupError);
  });

  it("rejects duplicate soldier ids", () => {
    const units = [makeUnit(FAST, coord(1, 1)), makeUnit(FAST, coord(2, 2))];
    expect(() => createBattle(1, makeSetup(units))).toThrow(/duplicate soldier id/);
  });

  it("rejects tiles outside the map", () => {
    const units = [makeUnit(FAST, coord(99, 99))];
    expect(() => createBattle(1, makeSetup(units))).toThrow(/outside the/);
  });

  it("rejects two soldiers sharing a tile", () => {
    const units = [makeUnit(FAST, coord(1, 1)), makeUnit(SLOW, coord(1, 1))];
    expect(() => createBattle(1, makeSetup(units))).toThrow(/share tile/);
  });

  it("rejects a map whose tiles do not match its grid", () => {
    const broken: BattleSetup = {
      map: { grid: MAP.grid, tiles: MAP.tiles.slice(0, 5) },
      units: defaultUnits(),
    };
    expect(() => createBattle(1, broken)).toThrow(/tiles/);
  });
});

/* --------------------------------------------------------------------------
 * validateCommand
 * ------------------------------------------------------------------------ */

describe("validateCommand", () => {
  it("accepts a legal wait from the acting soldier", () => {
    const state = createBattle(1, makeSetup());
    expect(validateCommand(state, wait(state))).toBeNull();
  });

  it("refuses a wait from the wrong soldier", () => {
    const state = createBattle(1, makeSetup());
    expect(validateCommand(state, wait(state, SLOW))?.reason).toBe("not-your-turn");
  });

  it("refuses an action the soldier was never trained to order (T229)", () => {
    const units = [
      makeUnit(FAST, coord(1, 1), {
        stats: { ...BASE_STATS, spd: 30 },
        actionIds: [INSTANT_ACTION.id],
      }),
      makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 10 } }),
    ];
    const state = createBattle(1, makeActionSetup([INSTANT_ACTION, SHORT_CHARGE], units));
    expect(validateCommand(state, actCommand(state, INSTANT_ACTION.id))).toBeNull();
    expect(validateCommand(state, actCommand(state, SHORT_CHARGE.id))?.reason).toBe(
      "ability-not-known",
    );

    // A soldier with no actionIds keeps the whole catalogue (authored fixtures).
    const open = createBattle(1, makeActionSetup([INSTANT_ACTION, SHORT_CHARGE]));
    expect(validateCommand(open, actCommand(open, SHORT_CHARGE.id))).toBeNull();
  });

  it("round-trips a soldier's action loadout through the serialiser (T229)", () => {
    const units = [
      makeUnit(FAST, coord(1, 1), { actionIds: [INSTANT_ACTION.id] }),
      makeUnit(SLOW, coord(3, 2)),
    ];
    const state = createBattle(1, makeActionSetup([INSTANT_ACTION], units));
    const restored = deserializeBattleState(serializeBattleState(state));
    expect(findUnit(restored, FAST)?.actionIds).toEqual([INSTANT_ACTION.id]);
    expect(findUnit(restored, SLOW)?.actionIds).toBeUndefined();
  });
});

/* --------------------------------------------------------------------------
 * step — turn lifecycle
 * ------------------------------------------------------------------------ */

describe("step — turn lifecycle", () => {
  it("announces the battle and runs exactly one turn per command", () => {
    const state = createBattle(1815, makeSetup());

    const first = step(state, wait(state));
    expect(first.rejection).toBeUndefined();
    expect(first.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "turnEnded",
      "turnStarted",
    ]);
    expect(first.state).not.toBe(state);
    expect(first.state.started).toBe(true);
    expect(startedActors(first.events)).toEqual(
      previewTurns(
        createOrdersTempo([FAST, SLOW], { seed: 1815 }),
        speedLookup({ [FAST]: 30, [SLOW]: 10 }),
        2,
      ),
    );

    const second = step(first.state, wait(first.state));
    expect(second.events.map((event) => event.kind)).toEqual(["turnEnded", "turnStarted"]);
  });

  it("emits only well-formed, JSON-serialisable events", () => {
    const { events } = waitThrough(createBattle(1815, makeSetup()), 3);
    expect(events.every(isBattleEvent)).toBe(true);
    expect(JSON.parse(JSON.stringify(events))).toEqual(events);
  });

  it("follows the same actor order as the Orders Tempo forecast", () => {
    const seed = "quatre-bras";
    const speedOf = speedLookup({ [FAST]: 30, [SLOW]: 10 });
    const expected = previewTurns(createOrdersTempo([FAST, SLOW], { seed }), speedOf, 7);

    const { events } = waitThrough(createBattle(seed, makeSetup()), 6);
    expect(startedActors(events)).toEqual(expected);
  });

  it("leaves the input state byte-identical on a successful step", () => {
    const state = createBattle(1815, makeSetup());
    const before = JSON.stringify(state);
    step(state, wait(state));
    expect(JSON.stringify(state)).toBe(before);
  });
});

/* --------------------------------------------------------------------------
 * step — rejection without mutation
 * ------------------------------------------------------------------------ */

describe("step — rejection without mutation", () => {
  it("rejects a malformed command", () => {
    const state = createBattle(1, makeSetup());
    const malformed = { kind: "wait" } as unknown as Command;

    const result = step(state, malformed);
    expect(result.rejection?.reason).toBe("malformed");
    expect(result.events).toEqual([]);
    expect(result.state).toBe(state);
  });

  it("rejects a soldier who is not on the field", () => {
    const state = createBattle(1, makeSetup());
    const result = step(state, { kind: "wait", unitId: asUnitId("unit-ghost") });
    expect(result.rejection?.reason).toBe("unknown-unit");
    expect(result.state).toBe(state);
  });

  it("rejects a command from the wrong soldier", () => {
    const state = createBattle(1, makeSetup());
    const result = step(state, wait(state, SLOW));
    expect(result.rejection?.reason).toBe("not-your-turn");
    expect(result.state).toBe(state);
  });

  it("rejects when nobody is ready to act", () => {
    const still = [
      makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 0 } }),
      makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 0 } }),
    ];
    const state = createBattle(1, makeSetup(still));
    const result = step(state, { kind: "wait", unitId: FAST });
    expect(result.rejection?.reason).toBe("no-actor");
    expect(result.state).toBe(state);
  });

  it("rejects a command from a soldier who is out of action", () => {
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;
    const downed: BattleState = {
      ...state,
      units: state.units.map((unit) => (unit.id === actor ? withHp(unit, 0) : unit)),
    };
    const result = step(downed, { kind: "wait", unitId: actor });
    expect(result.rejection?.reason).toBe("unit-out-of-action");
    expect(result.state).toBe(downed);
  });

  it("rejects any command once the battle has ended", () => {
    const state = createBattle(1, makeSetup());
    const finished: BattleState = { ...state, phase: "finished", outcome: "draw" };
    const result = step(finished, wait(state));
    expect(result.rejection?.reason).toBe("battle-over");
    expect(result.state).toBe(finished);
  });

  it("accepts the basic face and hold orders from the acting soldier", () => {
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;

    const face: Command = { kind: "face", unitId: actor, facing: "east" };
    expect(validateCommand(state, face)).toBeNull();

    const hold: Command = { kind: "hold", unitId: actor };
    expect(validateCommand(state, hold)).toBeNull();
  });

  it("refuses a Volley or Guard Sortie the battle cannot resolve (T177)", () => {
    // A sandbox battle carries no volley and no formation catalogue, so the
    // engine reports the honest cause rather than the old blanket
    // `unsupported`: it simply does not know the ability.
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;

    const volley: Command = {
      kind: "volley",
      unitId: actor,
      abilityId: asAbilityId("rifle-volley"),
      target: { kind: "self" },
      honour: 1,
    };
    expect(validateCommand(state, volley)?.reason).toBe("unknown-ability");

    const guardSortie: Command = {
      kind: "guardSortie",
      unitId: actor,
      guardSortieId: asGuardSortieId("old-guard"),
    };
    expect(validateCommand(state, guardSortie)?.reason).toBe("unknown-ability");
  });
});

/* --------------------------------------------------------------------------
 * T024 — action resolution pipeline (declare → charge → resolve → end-turn)
 * ------------------------------------------------------------------------ */

describe("step — action resolution pipeline", () => {
  it("resolves an instant action: declare, pay Élan, resolve, end turn", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const mpBefore = findUnit(state, actor)!.mp;

    const result = step(state, actCommand(state));
    expect(result.rejection).toBeUndefined();
    expect(result.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "abilityUsed",
      "mpChanged",
      "abilityResolved",
      "turnEnded",
      "turnStarted",
    ]);

    const paid = findUnit(result.state, actor)!;
    expect(paid.mp).toBe(mpBefore - INSTANT_ACTION.mpCost);
    expect(result.state.pendingActions).toEqual([]);
    expect(result.state.tempo.entries.every((entry) => entry.pending.length === 0)).toBe(true);
  });

  it("announces a charging action and resolves it when its timer elapses", () => {
    const state = createBattle(1815, makeActionSetup([SHORT_CHARGE]));
    const actor = state.currentActorId as UnitId;

    const result = step(state, actCommand(state, SHORT_CHARGE.id));
    // The two-tick charge elapses while Orders Tempo waits for the next actor,
    // so declaration and resolution land in the same step, in pipeline order.
    expect(result.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "abilityUsed",
      "mpChanged",
      "chargeStarted",
      "turnEnded",
      "chargeResolved",
      "abilityResolved",
      "turnStarted",
    ]);

    const started = result.events.find(
      (event): event is Extract<BattleEvent, { kind: "chargeStarted" }> =>
        event.kind === "chargeStarted",
    );
    expect(started).toMatchObject({
      unitId: actor,
      abilityId: SHORT_CHARGE.id,
      ticks: SHORT_CHARGE.chargeTime,
    });
    expect(result.state.pendingActions).toEqual([]);
  });

  it("keeps a long charge pending until the tempo clock reaches it", () => {
    const state = createBattle(1815, makeActionSetup([LONG_CHARGE]));
    const actor = state.currentActorId as UnitId;

    const first = step(state, actCommand(state, LONG_CHARGE.id));
    expect(first.state.pendingActions).toHaveLength(1);
    expect(first.state.pendingActions[0]).toMatchObject({
      unitId: actor,
      abilityId: LONG_CHARGE.id,
      declaredTick: state.tempo.tick,
    });
    expect(first.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "abilityUsed",
      "chargeStarted",
      "turnEnded",
      "turnStarted",
    ]);
    expect(first.events.some((event) => event.kind === "mpChanged")).toBe(false);

    // Wait through the turns until the charge finally resolves.
    let working = first.state;
    const later: BattleEvent[] = [];
    for (let i = 0; i < 40 && working.pendingActions.length > 0; i++) {
      const nextActor = working.currentActorId;
      if (nextActor === null) break;
      const result = step(working, { kind: "wait", unitId: nextActor });
      working = result.state;
      later.push(...result.events);
    }

    expect(working.pendingActions).toEqual([]);
    expect(later.map((event) => event.kind)).toContain("chargeResolved");
    expect(later.map((event) => event.kind)).toContain("abilityResolved");
    expect(working.tempo.entries.every((entry) => entry.pending.length === 0)).toBe(true);
  });

  it("emits only well-formed events and leaves the input untouched", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION, SHORT_CHARGE]));
    const before = JSON.stringify(state);

    const result = step(state, actCommand(state, INSTANT_ACTION.id));
    expect(result.events.every(isBattleEvent)).toBe(true);
    expect(JSON.parse(JSON.stringify(result.events))).toEqual(result.events);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("resolves a soldier-targeted action and records the named target", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const target = state.units.find((unit) => unit.id !== actor)!;

    const result = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "unit", unitId: target.id },
    });

    const used = result.events.find(
      (event): event is Extract<BattleEvent, { kind: "abilityUsed" }> =>
        event.kind === "abilityUsed",
    );
    const resolved = result.events.find(
      (event): event is Extract<BattleEvent, { kind: "abilityResolved" }> =>
        event.kind === "abilityResolved",
    );
    expect(used?.targetId).toBe(target.id);
    expect(used?.at).toEqual(target.at);
    expect(resolved?.targetId).toBe(target.id);
  });

  it("rejects an action this battle does not know", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const result = step(state, actCommand(state, asAbilityId("unknown-action")));
    expect(result.rejection?.reason).toBe("unknown-ability");
    expect(result.state).toBe(state);
    expect(result.events).toEqual([]);
  });

  it("rejects an action the soldier cannot afford", () => {
    const expensive: ActionSpec = {
      ...INSTANT_ACTION,
      id: asAbilityId("grand-barrage"),
      mpCost: 999,
    };
    const state = createBattle(1815, makeActionSetup([expensive]));
    const result = step(state, actCommand(state, expensive.id));
    expect(result.rejection?.reason).toBe("insufficient-elan");
    expect(result.state).toBe(state);
  });

  it("rejects a target that is not on the field", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const result = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "unit", unitId: asUnitId("unit-ghost") },
    });
    expect(result.rejection?.reason).toBe("invalid-target");

    const offMap = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "tile", at: coord(99, 99) },
    });
    expect(offMap.rejection?.reason).toBe("invalid-target");
  });

  it("replays an action log deterministically from a seed", () => {
    const setup = makeActionSetup([INSTANT_ACTION, SHORT_CHARGE]);
    const play = (): string => {
      let state = createBattle("sainte-colombe", setup);
      const commands: Command[] = [actCommand(state, INSTANT_ACTION.id)];
      state = step(state, commands[0]).state;
      while (state.currentActorId !== null && commands.length < 8) {
        const command: Command = { kind: "wait", unitId: state.currentActorId };
        commands.push(command);
        state = step(state, command).state;
      }
      return JSON.stringify(state);
    };
    expect(play()).toBe(play());
  });
});

/* --------------------------------------------------------------------------
 * T115 — native move-and-act turn
 *
 * A `move` no longer ends the Orders Tempo turn: it records that the march is
 * spent and leaves the actor to follow up with an `act` (or close the turn with
 * `wait` / `hold`). The move remains a real command in the replay log.
 * ------------------------------------------------------------------------ */

describe("step — native move-and-act turn (T115)", () => {
  it("leaves the turn open after a move so an act can follow", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    const moved = step(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });
    expect(moved.rejection).toBeUndefined();
    expect(moved.state.currentActorId).toBe(actor);
    expect(moved.state.hasMovedThisTurn).toBe(true);
    // The free move emits only `moved`; it does not spend the turn.
    expect(moved.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "moved",
    ]);

    const acted = step(moved.state, actCommand(moved.state));
    expect(acted.rejection).toBeUndefined();
    expect(acted.events.map((event) => event.kind)).toContain("turnEnded");
    expect(acted.events.map((event) => event.kind)).toContain("abilityResolved");
    expect(acted.state.hasMovedThisTurn).toBe(false);
  });

  it("closes a move-only turn with an explicit wait", () => {
    const state = createBattle(1815, makeSetup());
    const actor = state.currentActorId as UnitId;

    const moved = step(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });
    expect(moved.state.hasMovedThisTurn).toBe(true);

    const waited = step(moved.state, wait(moved.state));
    expect(waited.rejection).toBeUndefined();
    expect(waited.state.hasMovedThisTurn).toBe(false);
    expect(waited.events.map((event) => event.kind)).toEqual(["turnEnded", "turnStarted"]);
  });

  it("refuses a second march in the same turn without mutation", () => {
    const state = createBattle(1815, makeSetup());
    const actor = state.currentActorId as UnitId;
    const moved = step(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });

    const again = step(moved.state, {
      kind: "move",
      unitId: actor,
      path: [coord(2, 1), coord(3, 1)],
    });
    expect(again.rejection?.reason).toBe("already-moved");
    expect(again.state).toBe(moved.state);
    expect(again.events).toEqual([]);
  });

  it("replays a move-then-act log deterministically", () => {
    const play = (): string => {
      let state = createBattle("trafalgar", makeActionSetup([INSTANT_ACTION]));
      const actor = state.currentActorId as UnitId;
      state = step(state, {
        kind: "move",
        unitId: actor,
        path: [coord(1, 1), coord(2, 1)],
      }).state;
      state = step(state, actCommand(state)).state;
      return JSON.stringify(state);
    };
    expect(play()).toBe(play());
  });
});

/* --------------------------------------------------------------------------
 * T124 — folded move-and-act command
 *
 * Peer lesson L3: a full FFTA turn is **Move + Act**, each once. An `act` may
 * carry an optional `move { to, order }` clause so the whole turn is one
 * atomically validated, replayable command that settles Orders Tempo once.
 * `order` is required (`"before"` = close and strike; `"after"` = hit and
 * retreat) because it changes the tile the action resolves from.
 * ------------------------------------------------------------------------ */

describe("step — folded move-and-act turn (T124)", () => {
  it("resolves a 'before' fold from the destination and settles the turn once", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const mpBefore = findUnit(state, actor)!.mp;

    const result = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "before" },
    });

    expect(result.rejection).toBeUndefined();
    // The march happens first, then the action resolves from the destination.
    expect(result.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "moved",
      "abilityUsed",
      "mpChanged",
      "abilityResolved",
      "turnEnded",
      "turnStarted",
    ]);
    expect(findUnit(result.state, actor)?.at).toEqual(coord(2, 1));
    expect(findUnit(result.state, actor)?.mp).toBe(mpBefore - INSTANT_ACTION.mpCost);
    // Exactly one turn is settled and the free-move flag is cleared.
    expect(result.events.filter((event) => event.kind === "turnEnded")).toHaveLength(1);
    expect(result.state.hasMovedThisTurn).toBe(false);
  });

  it("a 'before' fold leaves the same state as a separate move then act", () => {
    const start = createBattle("la-haye-sainte", makeActionSetup([INSTANT_ACTION]));
    const actor = start.currentActorId as UnitId;

    const moved = step(start, { kind: "move", unitId: actor, path: [coord(1, 1), coord(2, 1)] });
    const thenActed = step(moved.state, actCommand(moved.state, INSTANT_ACTION.id));

    const folded = step(start, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "before" },
    });

    expect(folded.rejection).toBeUndefined();
    expect(thenActed.rejection).toBeUndefined();
    expect(JSON.stringify(folded.state)).toBe(JSON.stringify(thenActed.state));
    // The folded event stream is exactly the two commands' streams concatenated.
    expect(folded.events).toEqual([...moved.events, ...thenActed.events]);
  });

  it("resolves an 'after' fold from the origin, then retreats", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    const result = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "after" },
    });

    expect(result.rejection).toBeUndefined();
    // Action first (from the origin), then the march.
    expect(result.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "abilityUsed",
      "mpChanged",
      "abilityResolved",
      "moved",
      "turnEnded",
      "turnStarted",
    ]);
    expect(findUnit(result.state, actor)?.at).toEqual(coord(2, 1));
    expect(result.events.filter((event) => event.kind === "turnEnded")).toHaveLength(1);
  });

  it("refuses a folded march beyond Move without mutation", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    const result = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(5, 0), order: "before" },
    });

    expect(result.rejection?.reason).toBe("illegal-move");
    expect(result.state).toBe(state);
    expect(result.events).toEqual([]);
  });

  it("refuses a folded march when the soldier has already moved", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const moved = step(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });

    const again = step(moved.state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(3, 1), order: "before" },
    });

    expect(again.rejection?.reason).toBe("already-moved");
    expect(again.state).toBe(moved.state);
    expect(again.events).toEqual([]);
  });

  it("requires an explicit order on the folded move clause", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    // Omitting `order` (or using an unknown one) is a malformed command: the
    // engine must never default it, because it decides where the act resolves.
    const missingOrder = {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1) },
    } as unknown as Command;
    expect(validateCommand(state, missingOrder)?.reason).toBe("malformed");

    const badOrder = {
      ...missingOrder,
      move: { to: coord(2, 1), order: "during" },
    } as unknown as Command;
    expect(validateCommand(state, badOrder)?.reason).toBe("malformed");

    const result = step(state, missingOrder);
    expect(result.rejection?.reason).toBe("malformed");
    expect(result.state).toBe(state);
  });

  it("replays a folded command deterministically", () => {
    const play = (): string => {
      const state = createBattle("borodino", makeActionSetup([INSTANT_ACTION]));
      const actor = state.currentActorId as UnitId;
      return JSON.stringify(
        step(state, {
          kind: "act",
          unitId: actor,
          abilityId: INSTANT_ACTION.id,
          target: { kind: "self" },
          move: { to: coord(2, 1), order: "before" },
        }).state,
      );
    };
    expect(play()).toBe(play());
  });
});

/* --------------------------------------------------------------------------
 * T127 — per-turn action budget (`hasActedThisTurn`)
 *
 * Peer lesson L6: the FFTA turn is Move + Act, each once. `hasMovedThisTurn`
 * already tracked the march; these tests pin the second half of the budget so
 * free/extra actions have somewhere to hook in later.
 * ------------------------------------------------------------------------ */

describe("step — per-turn action budget (T127)", () => {
  it("starts a turn with both slots unspent", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    expect(state.hasMovedThisTurn).toBe(false);
    expect(state.hasActedThisTurn).toBe(false);
  });

  it("records the move slot on a march and the act slot on an act", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    // A march spends the move slot only and leaves the turn open (T115).
    const moved = applyCommand(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });
    expect(moved.rejection).toBeUndefined();
    expect(moved.state.hasMovedThisTurn).toBe(true);
    expect(moved.state.hasActedThisTurn).toBe(false);
    expect(moved.state.currentActorId).toBe(actor);

    // The act spends the act slot. `applyCommand` has not advanced the clock
    // yet, so both slots are visible on the completed turn.
    const acted = applyCommand(moved.state, actCommand(moved.state));
    expect(acted.rejection).toBeUndefined();
    expect(acted.state.hasMovedThisTurn).toBe(true);
    expect(acted.state.hasActedThisTurn).toBe(true);
    expect(acted.state.currentActorId).toBeNull();

    // Advancing opens the next soldier's turn with a fresh budget.
    const advanced = advanceToDecision(acted.state);
    expect(advanced.state.hasMovedThisTurn).toBe(false);
    expect(advanced.state.hasActedThisTurn).toBe(false);
  });

  it("does not consume the act slot for wait, face or hold", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const moved = applyCommand(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;

    const closingOrders: Command[] = [
      { kind: "wait", unitId: actor },
      { kind: "face", unitId: actor, facing: "east" },
      { kind: "hold", unitId: actor },
    ];
    for (const command of closingOrders) {
      const applied = applyCommand(moved, command);
      expect(applied.rejection).toBeUndefined();
      // The move stays recorded, but the free order never takes the act slot.
      expect(applied.state.hasMovedThisTurn).toBe(true);
      expect(applied.state.hasActedThisTurn).toBe(false);
    }
  });

  it("resets both flags exactly once, when the turn advances", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const moved = applyCommand(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;

    // A free move leaves the turn open: advancing is idempotent and must keep
    // the in-progress budget intact (the same object is returned).
    const stillOpen = advanceToDecision(moved);
    expect(stillOpen.state).toBe(moved);
    expect(stillOpen.state.hasMovedThisTurn).toBe(true);
    expect(stillOpen.state.hasActedThisTurn).toBe(false);

    // Closing the turn does not reset them either; only the advance does.
    const closed = applyCommand(moved, wait(moved));
    expect(closed.state.hasMovedThisTurn).toBe(true);
    expect(closed.state.hasActedThisTurn).toBe(false);

    const advanced = advanceToDecision(closed.state);
    expect(advanced.state.hasMovedThisTurn).toBe(false);
    expect(advanced.state.hasActedThisTurn).toBe(false);
    expect(advanced.state.currentActorId).not.toBeNull();
  });

  it("marks a folded act as spending both slots", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    const applied = applyCommand(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "before" },
    });
    expect(applied.rejection).toBeUndefined();
    expect(applied.state.hasMovedThisTurn).toBe(true);
    expect(applied.state.hasActedThisTurn).toBe(true);
    expect(findUnit(applied.state, actor)?.at).toEqual(coord(2, 1));
  });

  it("survives a save/load round-trip", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const moved = applyCommand(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;
    expect(moved.hasActedThisTurn).toBe(false);
    const json = serializeBattleState(moved);
    expect(deserializeBattleState(json)).toEqual(moved);
  });
});

/* --------------------------------------------------------------------------
 * T141 — the turn budget is authoritative
 *
 * T127 recorded the move/act slots; T141 makes `validateCommand` enforce them
 * as the single source of truth. A second action — standalone or folded — is
 * refused, a folded march still respects move-once, the free orders can always
 * close a turn without erasing a spent slot, and a mid-turn save restores the
 * exact budget.
 * ------------------------------------------------------------------------ */

describe("turn budget — move-once / act-once (T141)", () => {
  /** A started mid-turn state whose act slot is already spent. */
  function actedState(): { state: BattleState; actor: UnitId } {
    const state = beginBattle(createBattle(1815, makeActionSetup([INSTANT_ACTION]))).state;
    return { state: { ...state, hasActedThisTurn: true }, actor: state.currentActorId as UnitId };
  }

  it("refuses a second action in the same turn without mutation", () => {
    const { state, actor } = actedState();
    const mpBefore = findUnit(state, actor)!.mp;

    expect(validateCommand(state, actCommand(state))?.reason).toBe("already-acted");

    const result = step(state, actCommand(state));
    expect(result.rejection?.reason).toBe("already-acted");
    expect(result.state).toBe(state);
    expect(result.events).toEqual([]);
    expect(findUnit(result.state, actor)?.mp).toBe(mpBefore);
    expect(result.state.currentActorId).toBe(actor);
  });

  it("applies the act-once gate to a folded act.move as well", () => {
    const { state, actor } = actedState();
    const folded: Command = {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "before" },
    };

    // Act-once is checked before the folded march, so no slot slips through.
    const result = step(state, folded);
    expect(result.rejection?.reason).toBe("already-acted");
    expect(result.state).toBe(state);
    expect(result.events).toEqual([]);
  });

  it("keeps the move-once gate on a folded act.move (but allows a plain act)", () => {
    const state = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;
    const moved = applyCommand(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;

    const folded: Command = {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(3, 1), order: "before" },
    };
    expect(validateCommand(moved, folded)?.reason).toBe("already-moved");
    expect(step(moved, folded).state).toBe(moved);

    // The same direction is not a false positive: an action with no march is
    // still legal after the move slot is spent.
    expect(validateCommand(moved, actCommand(moved))).toBeNull();
    const acted = step(moved, actCommand(moved));
    expect(acted.rejection).toBeUndefined();
    expect(acted.state.hasActedThisTurn).toBe(false); // next actor's fresh budget
  });

  it("accepts a wait after either slot, without erasing the spent slot", () => {
    const start = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actor = start.currentActorId as UnitId;

    // Move then wait: the march stays recorded on the closed turn.
    const moved = applyCommand(start, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;
    expect(validateCommand(moved, wait(moved))).toBeNull();
    const closedAfterMove = applyCommand(moved, wait(moved));
    expect(closedAfterMove.rejection).toBeUndefined();
    expect(closedAfterMove.state.hasMovedThisTurn).toBe(true);
    expect(closedAfterMove.state.hasActedThisTurn).toBe(false);

    // Act spent then wait: the free order must not reset the act slot.
    const { state: spent } = actedState();
    expect(validateCommand(spent, wait(spent))).toBeNull();
    const closedAfterAct = applyCommand(spent, wait(spent));
    expect(closedAfterAct.rejection).toBeUndefined();
    expect(closedAfterAct.state.hasActedThisTurn).toBe(true);
    expect(closedAfterAct.state.hasMovedThisTurn).toBe(false);
    expect(closedAfterAct.state.currentActorId).toBeNull();

    // Advancing into the next turn hands out a fresh budget.
    const advanced = advanceToDecision(closedAfterAct.state);
    expect(advanced.state.hasMovedThisTurn).toBe(false);
    expect(advanced.state.hasActedThisTurn).toBe(false);
    expect(advanced.state.currentActorId).not.toBeNull();
  });

  it("restores an honest budget from a mid-turn save", () => {
    const start = beginBattle(createBattle(1815, makeActionSetup([INSTANT_ACTION]))).state;
    const actor = start.currentActorId as UnitId;
    const moved = applyCommand(start, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    }).state;

    const restored = deserializeBattleState(serializeBattleState(moved));
    expect(restored).toEqual(moved);
    expect(restored.hasMovedThisTurn).toBe(true);
    expect(
      validateCommand(restored, {
        kind: "move",
        unitId: actor,
        path: [coord(2, 1), coord(3, 1)],
      })?.reason,
    ).toBe("already-moved");
    expect(validateCommand(restored, actCommand(restored))).toBeNull();

    // The act-spent side of the budget survives too.
    const { state: spent } = actedState();
    const restoredSpent = deserializeBattleState(serializeBattleState(spent));
    expect(restoredSpent.hasActedThisTurn).toBe(true);
    expect(validateCommand(restoredSpent, actCommand(restoredSpent))?.reason).toBe("already-acted");
  });
});

describe("buildActionCatalogue", () => {
  it("indexes specs by id and copies them", () => {
    const catalogue = buildActionCatalogue([INSTANT_ACTION]);
    expect(catalogue[INSTANT_ACTION.id]).toEqual(INSTANT_ACTION);
    expect(catalogue[INSTANT_ACTION.id]).not.toBe(INSTANT_ACTION);
  });

  it("rejects duplicate or malformed specs", () => {
    expect(() => buildActionCatalogue([INSTANT_ACTION, INSTANT_ACTION])).toThrow(/duplicate/);
    expect(() => buildActionCatalogue([{ ...INSTANT_ACTION, chargeTime: -1 }])).toThrow(
      /chargeTime/,
    );
  });
});

/* --------------------------------------------------------------------------
 * Determinism
 * ------------------------------------------------------------------------ */

describe("step — determinism", () => {
  it("replays identically from the same seed and command log", () => {
    const play = (): string => {
      const { state } = waitThrough(createBattle("austerlitz", makeSetup()), 10);
      return JSON.stringify(state);
    };
    expect(play()).toBe(play());
  });

  it("breaks same-charge ties by a stable unit-id order, independent of seed", () => {
    const tied = [
      makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 20 } }),
      makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 20 } }),
      makeUnit(asUnitId("unit-third"), coord(5, 3), { stats: { ...BASE_STATS, spd: 20 } }),
    ];
    const orderFor = (seed: string): string => {
      const { events } = waitThrough(createBattle(seed, makeSetup(tied)), 8);
      return startedActors(events).join(",");
    };
    const alpha = orderFor("alpha");
    expect(alpha).toBe(orderFor("beta"));
    expect(alpha).toBe(orderFor("gamma"));
    // unit-fast < unit-slow < unit-third lexicographically.
    expect(alpha.startsWith("unit-fast,unit-slow,unit-third")).toBe(true);
  });

  it("exposes the deployed soldier through findUnit", () => {
    const state = createBattle(1, makeSetup());
    expect(findUnit(state, FAST)?.id).toBe(FAST);
    expect(findUnit(state, asUnitId("unit-ghost"))).toBeUndefined();
  });
});

/* --------------------------------------------------------------------------
 * T031 — win/lose objectives
 *
 * These pin the task's "done when": annihilation, rout, survive-N and
 * capture/defend objectives each conclude the battle and emit a single
 * `battleEnded` event with the outcome stated from the company's point of view.
 * ------------------------------------------------------------------------ */

const OBJECTIVE_MAP = createTerrainMap(6, 4, "field");

/** A company soldier and one hostile, so enemy-counting objectives are real. */
function objectiveRoster(): Unit[] {
  return [
    makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 30 } }),
    makeUnit(SLOW, coord(3, 2), { side: "enemy", stats: { ...BASE_STATS, spd: 10 } }),
  ];
}

function makeObjectiveBattle(
  objective: Objective,
  units: readonly Unit[] = objectiveRoster(),
): BattleState {
  return createBattle(1815, { map: OBJECTIVE_MAP, units, objective });
}

/** Put the named soldier out of action, leaving the rest of the state intact. */
function downed(state: BattleState, unitId: UnitId): BattleState {
  return {
    ...state,
    units: state.units.map((unit) => (unit.id === unitId ? withHp(unit, 0) : unit)),
  };
}

/** The `battleEnded` events in a stream (there must never be more than one). */
function battleEndedEvents(events: readonly BattleEvent[]): BattleEvent[] {
  return events.filter((event) => event.kind === "battleEnded");
}

describe("step — win/lose objectives (T031)", () => {
  it("annihilation: wins when the last enemy is out of action", () => {
    const start = makeObjectiveBattle({ kind: "annihilation" });
    const enemy = start.units.find((unit) => unit.side === "enemy") as Unit;

    const result = step(downed(start, enemy.id), wait(downed(start, enemy.id)));
    expect(result.state.phase).toBe("finished");
    expect(result.state.outcome).toBe("companyVictory");
    expect(battleEndedEvents(result.events)).toHaveLength(1);
    // Nothing opens a turn after the battle has ended.
    expect(result.events[result.events.length - 1]?.kind).toBe("battleEnded");
  });

  it("annihilation: loses if the company is wiped out", () => {
    // The enemy is fastest, so it holds the turn while the company is down.
    const start = makeObjectiveBattle({ kind: "annihilation" }, [
      makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 10 } }),
      makeUnit(SLOW, coord(3, 2), { side: "enemy", stats: { ...BASE_STATS, spd: 30 } }),
    ]);
    expect(start.currentActorId).toBe(SLOW);

    const wiped = downed(start, FAST);
    const result = step(wiped, wait(wiped));
    expect(result.state.outcome).toBe("companyDefeat");
    expect(battleEndedEvents(result.events)).toHaveLength(1);
  });

  it("rout: breaks the enemy once enough soldiers are out of action", () => {
    const start = makeObjectiveBattle({ kind: "rout", defeated: 1 });
    const enemy = start.units.find((unit) => unit.side === "enemy") as Unit;

    const first = step(start, wait(start));
    expect(first.state.phase).toBe("active");
    expect(first.state.objective?.turnsElapsed).toBe(1);

    const broke = step(downed(first.state, enemy.id), wait(downed(first.state, enemy.id)));
    expect(broke.state.phase).toBe("finished");
    expect(broke.state.outcome).toBe("companyVictory");
    expect(broke.events.map((event) => event.kind)).toContain("battleEnded");
  });

  it("survive: wins when the mission clock reaches the required turns", () => {
    const start = makeObjectiveBattle({ kind: "survive", turns: 2 });

    const first = step(start, wait(start));
    expect(first.state.phase).toBe("active");
    expect(first.state.objective).toMatchObject({ turnsElapsed: 1 });

    const second = step(first.state, wait(first.state));
    expect(second.state.phase).toBe("finished");
    expect(second.state.outcome).toBe("companyVictory");
    expect(battleEndedEvents(second.events)).toHaveLength(1);
  });

  it("capture: seizes the point when a company soldier occupies it", () => {
    const start = makeObjectiveBattle({ kind: "capture", at: coord(3, 1) });
    const actor = start.currentActorId as UnitId;

    // A native move leaves the turn open (T115), so the objective is scored
    // only once the turn is closed with an explicit wait.
    const moved = step(start, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1), coord(3, 1)],
    });
    expect(moved.rejection).toBeUndefined();
    expect(moved.state.phase).toBe("active");
    expect(moved.state.hasMovedThisTurn).toBe(true);

    const result = step(moved.state, wait(moved.state));
    expect(result.state.phase).toBe("finished");
    expect(result.state.outcome).toBe("companyVictory");
    expect(result.events[result.events.length - 1]?.kind).toBe("battleEnded");
  });

  it("defend: holds the point for the required turns", () => {
    const start = makeObjectiveBattle({ kind: "defend", at: coord(1, 1), turns: 2 });

    const first = step(start, wait(start));
    expect(first.state.phase).toBe("active");
    expect(first.state.objective?.heldTurns).toBe(1);

    const second = step(first.state, wait(first.state));
    expect(second.state.phase).toBe("finished");
    expect(second.state.outcome).toBe("companyVictory");
  });

  it("defend: fails if the enemy takes the point", () => {
    const start = makeObjectiveBattle({ kind: "defend", at: coord(3, 2), turns: 3 });
    const result = step(start, wait(start));
    expect(result.state.phase).toBe("finished");
    expect(result.state.outcome).toBe("companyDefeat");
    expect(battleEndedEvents(result.events)).toHaveLength(1);
  });

  it("rejects every later command once the objective has ended the battle", () => {
    const start = makeObjectiveBattle({ kind: "survive", turns: 1 });
    const finished = step(start, wait(start)).state;
    expect(finished.phase).toBe("finished");

    const actor = finished.units[0].id;
    const result = step(finished, { kind: "wait", unitId: actor });
    expect(result.rejection?.reason).toBe("battle-over");
    expect(result.state).toBe(finished);
  });

  it("leaves a sandbox battle (no objective) running", () => {
    const start = createBattle(1815, { map: OBJECTIVE_MAP, units: objectiveRoster() });
    let state = start;
    for (let i = 0; i < 6 && state.currentActorId !== null; i++) {
      state = step(state, { kind: "wait", unitId: state.currentActorId }).state;
    }
    expect(state.objective).toBeNull();
    expect(state.phase).toBe("active");
  });

  it("rejects a malformed objective at creation", () => {
    const malformed = { kind: "rout", defeated: 0 } as unknown as Objective;
    expect(() => makeObjectiveBattle(malformed)).toThrow(BattleSetupError);
  });

  it("carries objective progress through a move made earlier in the state", () => {
    const start = makeObjectiveBattle({ kind: "capture", at: coord(2, 1) });
    const actor = start.currentActorId as UnitId;
    const moved: BattleState = {
      ...start,
      units: start.units.map((unit) =>
        unit.id === actor ? withPosition(unit, coord(2, 1)) : unit,
      ),
    };
    const result = step(moved, wait(moved));
    expect(result.state.outcome).toBe("companyVictory");
    expect(result.events.some((event) => event.kind === "battleEnded")).toBe(true);
  });
});

/* --------------------------------------------------------------------------
 * T123 — advanceToDecision / applyCommand split
 *
 * Peer lesson L2: "who acts next" is a reusable primitive. `advanceToDecision`
 * is idempotent at a decision point, `applyCommand` applies exactly one command,
 * and `step` is the thin composition that still replays byte-identically.
 * ------------------------------------------------------------------------ */

describe("advanceToDecision + applyCommand (T123)", () => {
  it("is idempotent at a decision point", () => {
    const state = createBattle(1815, makeSetup());
    const advanced = advanceToDecision(state);

    // A living soldier already holds the turn: same object, no events.
    expect(advanced.state).toBe(state);
    expect(advanced.events).toEqual([]);
    expect(advanced.actorId).toBe(state.currentActorId);
    expect(advanced.terminal).toBe(false);

    // A native free move leaves the turn open (T115); advancing is still a no-op.
    const moved = step(state, {
      kind: "move",
      unitId: state.currentActorId as UnitId,
      path: [coord(1, 1), coord(2, 1)],
    }).state;
    const again = advanceToDecision(moved);
    expect(again.state).toBe(moved);
    expect(again.events).toEqual([]);
    expect(again.actorId).toBe(moved.currentActorId);
    expect(again.terminal).toBe(false);
  });

  it("applies one command, then surfaces the next actor with an advance", () => {
    const state = createBattle(1815, makeSetup());
    const applied = applyCommand(state, wait(state));

    expect(applied.rejection).toBeUndefined();
    // The command closed the turn and spent the charge; the next actor is not
    // chosen until the advance half runs.
    expect(applied.events.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
      "turnEnded",
    ]);
    expect(applied.state.currentActorId).toBeNull();

    const advanced = advanceToDecision(applied.state);
    expect(advanced.events.map((event) => event.kind)).toEqual(["turnStarted"]);
    expect(advanced.actorId).toBe(advanced.state.currentActorId);
    expect(advanced.state).not.toBe(applied.state);
  });

  it("step is the exact composition of the two primitives", () => {
    const start = createBattle("la-haye-sainte", makeActionSetup([INSTANT_ACTION]));
    const command: Command = {
      kind: "move",
      unitId: start.currentActorId as UnitId,
      path: [coord(1, 1), coord(2, 1)],
    };

    const viaStep = step(start, command);
    const applied = applyCommand(start, command);
    const advanced = advanceToDecision(applied.state);

    expect(JSON.stringify(viaStep.state)).toBe(JSON.stringify(advanced.state));
    expect(viaStep.events).toEqual([...applied.events, ...advanced.events]);
  });

  it("replays a fixed seed and command log byte-identically", () => {
    const play = (): string => {
      let state = createBattle(1815, makeActionSetup([INSTANT_ACTION, SHORT_CHARGE]));
      const commands: Command[] = [actCommand(state, INSTANT_ACTION.id)];
      state = step(state, commands[0]).state;
      while (state.currentActorId !== null && commands.length < 10) {
        const command = wait(state, state.currentActorId);
        commands.push(command);
        state = step(state, command).state;
      }
      return JSON.stringify(state);
    };

    expect(play()).toBe(play());
  });

  it("reports a terminal decision once the battle has finished", () => {
    const start = makeObjectiveBattle({ kind: "survive", turns: 1 });
    const finished = step(start, wait(start)).state;
    expect(finished.phase).toBe("finished");

    const advanced = advanceToDecision(finished);
    expect(advanced.terminal).toBe(true);
    expect(advanced.actorId).toBeNull();
    expect(advanced.state).toBe(finished);
    expect(advanced.events).toEqual([]);
  });
});

/* --------------------------------------------------------------------------
 * T129 — ordered beginTurn/endTurn upkeep pipeline
 *
 * Peer lessons L10/L14: the start-of-turn sequence must be one explicit,
 * ordered function — charge spend, per-turn flags, condition ticks, Élan
 * regeneration, objective scoring. These tests pin both the declared order and
 * the order the effects actually fire in, and prove the pipeline is wired into
 * a live `step`.
 * ------------------------------------------------------------------------ */

describe("runTurnUpkeep — ordered per-turn upkeep (T129)", () => {
  it("names the upkeep order explicitly", () => {
    expect(TURN_UPKEEP_PHASES).toEqual([
      "spendCharge",
      "resetTurnFlags",
      "tickConditions",
      "regenerateElan",
      "scoreObjective",
    ]);
  });

  it("runs charge spend, flags, conditions, Élan and objective in that order", () => {
    const start = createBattle(1815, {
      ...makeActionSetup([INSTANT_ACTION]),
      objective: { kind: "survive", turns: 1 } as Objective,
    });
    const actorId = start.currentActorId as UnitId;

    // Set up every phase so none is a silent no-op: Bleeding deals tick damage,
    // half Élan on a regen tick restores points, and `survive: 1` scores a turn.
    const prepared: BattleState = {
      ...start,
      units: start.units.map((unit) =>
        unit.id === actorId ? withMp(applyCondition(unit, "poison", { tick: 0 }).unit, 10) : unit,
      ),
      tempo: { ...start.tempo, tick: 10 },
      hasMovedThisTurn: true,
      hasActedThisTurn: true,
    };
    const chargeBefore = chargeOf(prepared.tempo, actorId) as number;

    const result = runTurnUpkeep(prepared);

    // The declared order is the executed order.
    expect(result.phases).toEqual([...TURN_UPKEEP_PHASES]);
    // Effects fire in the same order: condition tick → Élan regen → objective.
    expect(result.events.map((event) => event.kind)).toEqual([
      "damaged",
      "mpChanged",
      "battleEnded",
    ]);

    const actor = findUnit(result.state, actorId)!;
    expect(actor.hp).toBe(BASE_STATS.hp - 12); // Bleeding ticked.
    expect(actor.mp).toBe(14); // 10 + 20% of the 20-point pool (T149).
    expect(hasActiveCondition(actor, "poison")).toBe(true);
    // Charge spent (threshold deducted) and the per-turn budget cleared.
    expect(chargeOf(result.state.tempo, actorId)).toBe(
      Math.max(0, chargeBefore - prepared.tempo.threshold),
    );
    expect(result.state.hasMovedThisTurn).toBe(false);
    expect(result.state.hasActedThisTurn).toBe(false);
    // The objective scored exactly one completed turn.
    expect(result.state.phase).toBe("finished");
    expect(result.state.outcome).toBe("companyVictory");
    expect(result.state.objective?.turnsElapsed).toBe(1);
  });

  it("is wired into a live step: the incoming soldier ticks and regenerates", () => {
    // Both soldiers at Speed 10, so the first turn opens on tick 10 — a
    // regeneration tick — and the tie-break hands it to `unit-fast`.
    const roster = [
      makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 10 } }),
      makeUnit(SLOW, coord(3, 2), { stats: { ...BASE_STATS, spd: 10 } }),
    ];
    const start = createBattle(1815, makeSetup(roster));
    const actorId = start.currentActorId as UnitId;
    expect(start.tempo.tick).toBe(10);

    const prepared: BattleState = {
      ...start,
      units: start.units.map((unit) =>
        unit.id === actorId ? withMp(applyCondition(unit, "poison", { tick: 0 }).unit, 10) : unit,
      ),
    };

    const result = step(prepared, wait(prepared));
    const actor = findUnit(result.state, actorId)!;

    expect(actor.hp).toBe(BASE_STATS.hp - 12);
    expect(actor.mp).toBe(14); // 20% of the 20-point pool (T149).
    expect(
      result.events.some((event) => event.kind === "damaged" && event.unitId === actorId),
    ).toBe(true);
    expect(
      result.events.some((event) => event.kind === "mpChanged" && event.reason === "regenerated"),
    ).toBe(true);
  });

  it("keeps the input state byte-identical", () => {
    const start = createBattle(1815, makeActionSetup([INSTANT_ACTION]));
    const actorId = start.currentActorId as UnitId;
    const prepared: BattleState = {
      ...start,
      units: start.units.map((unit) =>
        unit.id === actorId ? withMp(applyCondition(unit, "poison", { tick: 0 }).unit, 10) : unit,
      ),
      tempo: { ...start.tempo, tick: 10 },
    };
    const before = JSON.stringify(prepared);

    runTurnUpkeep(prepared);

    expect(JSON.stringify(prepared)).toBe(before);
  });
});

/* --------------------------------------------------------------------------
 * T148 — per-action Orders Tempo costs
 * ------------------------------------------------------------------------ */

describe("Orders Tempo — closing a turn records its cost (T148)", () => {
  /** The recorded cost of the soldier's last closed turn. */
  const turnCostOf = (state: BattleState, id: UnitId): number | undefined =>
    state.tempo.entries.find((entry) => entry.unitId === id)?.turnCost;

  it("prices a plain wait at half the threshold", () => {
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;
    const result = step(state, wait(state));
    expect(result.rejection).toBeUndefined();
    expect(turnCostOf(result.state, actor)).toBe(50);
  });

  it("prices a march closed with a wait at 70", () => {
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;

    const moved = step(state, {
      kind: "move",
      unitId: actor,
      path: [coord(1, 1), coord(2, 1)],
    });
    expect(moved.rejection).toBeUndefined();

    const closed = step(moved.state, wait(moved.state, actor));
    expect(closed.rejection).toBeUndefined();
    expect(turnCostOf(closed.state, actor)).toBe(70);
  });

  it("prices an act at 80, whether marched into or not", () => {
    const state = createBattle(1, makeActionSetup([INSTANT_ACTION]));
    const actor = state.currentActorId as UnitId;

    const acted = step(state, actCommand(state));
    expect(acted.rejection).toBeUndefined();
    expect(turnCostOf(acted.state, actor)).toBe(80);

    const folded = step(state, {
      kind: "act",
      unitId: actor,
      abilityId: INSTANT_ACTION.id,
      target: { kind: "self" },
      move: { to: coord(2, 1), order: "before" },
    });
    expect(folded.rejection).toBeUndefined();
    expect(turnCostOf(folded.state, actor)).toBe(80);
  });

  it("spends the recorded cost when the soldier's next turn opens", () => {
    // One soldier, Speed 10: waiting leaves 100 − 50 = 50 charge, acting leaves
    // 100 − 80 = 20. The cost is spent at the start of the *next* turn, so the
    // state `step` returns already shows the difference.
    const speed = { ...BASE_STATS, spd: 10 };
    const solo = (abilities: readonly ActionSpec[] = []): BattleState => {
      const unit = makeUnit(FAST, coord(1, 1), { stats: speed });
      return createBattle(1, makeActionSetup(abilities, [unit]));
    };

    const waited = step(solo(), { kind: "wait", unitId: FAST });
    expect(waited.rejection).toBeUndefined();
    expect(chargeOf(waited.state.tempo, FAST)).toBe(50);

    const acted = step(solo([INSTANT_ACTION]), actCommand(solo([INSTANT_ACTION])));
    expect(acted.rejection).toBeUndefined();
    expect(chargeOf(acted.state.tempo, FAST)).toBe(20);
  });

  it("round-trips the recorded cost through a save", () => {
    const state = createBattle(1, makeSetup());
    const actor = state.currentActorId as UnitId;
    const closed = step(state, wait(state));

    const restored = deserializeBattleState(serializeBattleState(closed.state));
    expect(turnCostOf(restored, actor)).toBe(50);
    expect(chargeOf(restored.tempo, actor)).toBe(chargeOf(closed.state.tempo, actor));
  });
});

/* --------------------------------------------------------------------------
 * T172 — a battle carries its legal regime
 *
 * The Articles, the field regime, the unlocked Guard Sorties and the commander
 * are properties of *this battle*, so the state must carry them: `step` cannot
 * rule on a breach it cannot see. This block pins the seam — the shape, the
 * safe default, the authoring boundary and the save round-trip. No behaviour
 * reads the bundle yet.
 * ------------------------------------------------------------------------ */

describe("battle rules — the legal regime the state carries (T172)", () => {
  /** The default a sandbox battle gets: ordinary ground, no posting. */
  it("defaults an absent rules bundle to ordinary ground with no posting", () => {
    const state = createBattle(1, makeSetup());
    expect(state.rules.field.lawless).toBe(false);
    expect(state.rules.orders.articles).toEqual([]);
    expect(state.rules.orders.lawless).toBe(false);
    expect(state.rules.unlockedGuardSorties).toEqual([]);
    expect(state.rules.commanderId).toBeUndefined();
  });

  it("carries the supplied field, posting, unlocks and commander", () => {
    const state = createBattle(1, {
      ...makeSetup(),
      rules: {
        field: createArticlesField(asRegionId("blackwood")),
        orders: createBattleOrders([ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [asGuardSortieId("old-guard")],
        commanderId: FAST,
      },
    });
    expect(state.rules.field.regionId).toBe("blackwood");
    expect(state.rules.orders.articles.map((article) => article.id)).toEqual([ARTICLE_LIST[0]!.id]);
    expect(state.rules.unlockedGuardSorties).toEqual(["old-guard"]);
    expect(state.rules.commanderId).toBe(FAST);
  });

  it("carries a lawless No-Man's Land as an empty regime", () => {
    const state = createBattle(1, {
      ...makeSetup(),
      rules: {
        field: createNoMansLand(asRegionId("the-highlands")),
        orders: createFieldOrders(createNoMansLand(asRegionId("the-highlands")), [
          ARTICLE_LIST[0]!,
        ]),
        unlockedGuardSorties: [],
      },
    });
    expect(state.rules.field.lawless).toBe(true);
    expect(state.rules.orders.lawless).toBe(true);
    expect(state.rules.orders.articles).toEqual([]);
  });

  it("does not alias the setup's arrays", () => {
    const articles = [ARTICLE_LIST[0]!];
    const unlocked = [asGuardSortieId("old-guard")];
    const state = createBattle(1, {
      ...makeSetup(),
      rules: {
        field: createArticlesField(asRegionId("blackwood")),
        orders: createBattleOrders(articles),
        unlockedGuardSorties: unlocked,
      },
    });
    articles.length = 0;
    unlocked.length = 0;
    expect(state.rules.orders.articles).toHaveLength(1);
    expect(state.rules.unlockedGuardSorties).toHaveLength(1);
  });

  it("refuses a posting on a lawless field", () => {
    expect(() =>
      createBattle(1, {
        ...makeSetup(),
        rules: {
          field: createNoMansLand(asRegionId("the-highlands")),
          orders: createBattleOrders([ARTICLE_LIST[0]!]),
          unlockedGuardSorties: [],
        },
      }),
    ).toThrow(BattleSetupError);
  });

  it("refuses a commander who is not on the field", () => {
    expect(() =>
      createBattle(1, {
        ...makeSetup(),
        rules: {
          field: createArticlesField(asRegionId("blackwood")),
          orders: createBattleOrders([]),
          unlockedGuardSorties: [],
          commanderId: asUnitId("unit-not-here"),
        },
      }),
    ).toThrow(/commander/i);
  });

  it("refuses a duplicate unlocked Guard Sortie", () => {
    expect(() =>
      createBattle(1, {
        ...makeSetup(),
        rules: {
          field: createArticlesField(asRegionId("blackwood")),
          orders: createBattleOrders([]),
          unlockedGuardSorties: [asGuardSortieId("old-guard"), asGuardSortieId("old-guard")],
        },
      }),
    ).toThrow(/duplicate unlocked Guard Sortie/);
  });

  it("round-trips the regime through a save", () => {
    const state = createBattle(1, {
      ...makeSetup(),
      rules: {
        field: createArticlesField(asRegionId("blackwood")),
        orders: createBattleOrders([ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [asGuardSortieId("old-guard")],
        commanderId: FAST,
      },
    });
    const restored = deserializeBattleState(serializeBattleState(state));
    expect(restored).toEqual(state);
  });
});

/* --------------------------------------------------------------------------
 * T176 — conditions reach the turn loop
 *
 * Condition data already declared `statMods.spd` for Double-Quick and Bogged,
 * `blocksMove` for Pinned, `blocksAct` for Stunned and `blocksAbilities` for
 * Lamed, and `tempoSpeed` already implemented Haste/Slow — but nothing in the
 * battle layer read any of it, so no condition could slow a soldier's clock or
 * pin it in place. This block pins the wiring, not the data.
 * ------------------------------------------------------------------------ */

describe("conditions in the turn loop (T176)", () => {
  /** A field where the FAST soldier stands next to a foe it can reach. */
  function fieldWith(conditions: readonly ActiveCondition[]): BattleState {
    const actor = makeUnit(FAST, coord(1, 1), {
      stats: { ...BASE_STATS, spd: 20 },
      conditions,
    });
    const foe = makeUnit(SLOW, coord(4, 1), { side: "enemy" });
    return createBattle(1, makeActionSetup([INSTANT_ACTION], [actor, foe]));
  }

  it("speeds a Double-Quick soldier's Orders Tempo clock up", () => {
    const plain = fieldWith([]);
    const quick = fieldWith([{ conditionId: asConditionId("haste"), duration: 8 }]);
    expect(effectiveSpeed(findUnit(plain, FAST)!)).toBe(20);
    expect(effectiveSpeed(findUnit(quick, FAST)!)).toBe(24);
    // The scheduler reads the same number, so a hastened soldier charges faster.
    expect(battleSpeedOf(quick)(FAST)).toBe(24);
  });

  it("slows a Bogged soldier's Orders Tempo clock down", () => {
    const slow = fieldWith([{ conditionId: asConditionId("slow"), duration: 8 }]);
    expect(effectiveSpeed(findUnit(slow, FAST)!)).toBe(16);
    expect(battleSpeedOf(slow)(FAST)).toBe(16);
  });

  it("cancels Double-Quick and Bogged against each other", () => {
    const both = fieldWith([
      { conditionId: asConditionId("haste"), duration: 8 },
      { conditionId: asConditionId("slow"), duration: 8 },
    ]);
    expect(effectiveSpeed(findUnit(both, FAST)!)).toBe(20);
  });

  it("still reports zero Speed for a soldier out of action", () => {
    const downed = fieldWith([]);
    const unit = findUnit(downed, FAST)!;
    expect(effectiveSpeed({ ...unit, hp: 0 })).toBe(0);
  });

  it("refuses a march from a Pinned soldier but still allows an action", () => {
    const pinned = fieldWith([{ conditionId: asConditionId("immobilize"), duration: 8 }]);
    const move = validateCommand(pinned, {
      kind: "move",
      unitId: FAST,
      path: [coord(2, 1)],
    });
    expect(move?.reason).toBe("condition-blocks-move");
    // Pinned pins the feet, not the hands.
    expect(
      validateCommand(pinned, {
        kind: "act",
        unitId: FAST,
        abilityId: INSTANT_ACTION.id,
        target: { kind: "unit", unitId: SLOW },
      }),
    ).toBeNull();
  });

  it("refuses a Lamed soldier's action but still allows a march", () => {
    const lamed = fieldWith([{ conditionId: asConditionId("disable"), duration: 8 }]);
    expect(
      validateCommand(lamed, {
        kind: "act",
        unitId: FAST,
        abilityId: INSTANT_ACTION.id,
        target: { kind: "unit", unitId: SLOW },
      })?.reason,
    ).toBe("condition-blocks-ability");
    expect(
      validateCommand(lamed, { kind: "move", unitId: FAST, path: [coord(1, 1), coord(2, 1)] }),
    ).toBeNull();
  });

  it("refuses every order from a Stunned soldier", () => {
    const stunned = fieldWith([{ conditionId: asConditionId("stop"), duration: 8 }]);
    expect(
      validateCommand(stunned, { kind: "move", unitId: FAST, path: [coord(2, 1)] })?.reason,
    ).toBe("condition-blocks-act");
    expect(
      validateCommand(stunned, {
        kind: "act",
        unitId: FAST,
        abilityId: INSTANT_ACTION.id,
        target: { kind: "unit", unitId: SLOW },
      })?.reason,
    ).toBe("condition-blocks-act");
    expect(validateCommand(stunned, { kind: "wait", unitId: FAST })?.reason).toBe(
      "condition-blocks-act",
    );
  });

  it("lets a condition that lands mid-battle change the next tick's charge", () => {
    // Adding the condition to the state is exactly what a haste effect does, so
    // the scheduler must notice it on the very next advance.
    const before = fieldWith([]);
    const after = fieldWith([{ conditionId: asConditionId("haste"), duration: 8 }]);
    const speedBefore = battleSpeedOf(before)(FAST);
    const speedAfter = battleSpeedOf(after)(FAST);
    expect(speedAfter).toBeGreaterThan(speedBefore);
  });
});

/* --------------------------------------------------------------------------
 * T184 — an order card is a live order
 *
 * `playOrderCard` was tested in isolation, and `BattleState.rules.orders` is the
 * posting a battle is judged against (T174) — but no command could change it, so
 * a posting was immovable for a whole action. This block drives the command.
 * ------------------------------------------------------------------------ */

describe("order cards in a live battle (T184)", () => {
  /** A law-abiding field with `posting` in force and `hand` carried. */
  function cardBattle(options: {
    readonly hand: readonly OrderCard[];
    readonly posting?: readonly (typeof ARTICLE_LIST)[number][];
    readonly lawless?: boolean;
  }): BattleState {
    const field =
      options.lawless === true
        ? createNoMansLand(asRegionId("the-highlands"))
        : createArticlesField(asRegionId("blackwood"));
    return createBattle(7, {
      map: createTerrainMap(6, 4, "field"),
      units: [makeUnit(FAST, coord(1, 1)), makeUnit(SLOW, coord(4, 1), { side: "enemy" })],
      orderCards: options.hand,
      rules: {
        field,
        orders: createFieldOrders(field, options.posting ?? [ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [],
      },
    });
  }

  it("posts a Standing Order and records it in the battle log", () => {
    const card: OrderCard = { kind: "standingOrder", article: ARTICLE_LIST[1]! };
    const state = cardBattle({ hand: [card] });
    const before = state.rules.orders.articles.length;

    const result = step(state, { kind: "orderCard", unitId: FAST, card });

    expect(result.rejection).toBeUndefined();
    const event = result.events.find((entry) => entry.kind === "ordersCardPlayed");
    expect(event).toMatchObject({ card: "standingOrder", action: "added" });
    expect(result.state.rules.orders.articles).toHaveLength(before + 1);
    expect(result.state.rules.orders.articles.some((a) => a.id === ARTICLE_LIST[1]!.id)).toBe(true);
  });

  it("nullifies an active Article with a Counter-Order", () => {
    const article = ARTICLE_LIST[0]!;
    const card: OrderCard = { kind: "counterOrder", articleId: asArticleId(article.id) };
    const state = cardBattle({ hand: [card], posting: [article] });

    const result = step(state, { kind: "orderCard", unitId: FAST, card });

    expect(result.rejection).toBeUndefined();
    expect(result.state.rules.orders.articles.some((entry) => entry.id === article.id)).toBe(false);
    expect(result.events.map((event) => event.kind)).toContain("ordersCardPlayed");
  });

  it("refuses a Standing Order for an Article already in force", () => {
    const card: OrderCard = { kind: "standingOrder", article: ARTICLE_LIST[0]! };
    const state = cardBattle({ hand: [card], posting: [ARTICLE_LIST[0]!] });

    const result = step(state, { kind: "orderCard", unitId: FAST, card });
    expect(result.rejection?.reason).toBe("order-card-refused");
    expect(result.state).toBe(state);
  });

  it("refuses a Counter-Order for an Article not in force", () => {
    const card: OrderCard = { kind: "counterOrder", articleId: asArticleId(ARTICLE_LIST[2]!.id) };
    const state = cardBattle({ hand: [card] });

    const result = step(state, { kind: "orderCard", unitId: FAST, card });
    expect(result.rejection?.reason).toBe("order-card-refused");
    expect(result.state).toBe(state);
  });

  it("refuses every card on a lawless No-Man's Land", () => {
    const card: OrderCard = { kind: "standingOrder", article: ARTICLE_LIST[1]! };
    const state = cardBattle({ hand: [card], lawless: true });

    const result = step(state, { kind: "orderCard", unitId: FAST, card });
    expect(result.rejection?.reason).toBe("lawless");
    expect(result.state.rules.orders.articles).toEqual([]);
  });

  it("changes what the Provost judges from that point on", () => {
    // Post a standing order against fire, then fire: the Article the company
    // itself imposed now bites.
    const incendiary: ActionSpec = {
      id: asAbilityId("burning-shell"),
      mpCost: 0,
      chargeTime: 0,
      range: 4,
      power: 20,
      target: "enemy",
      effects: [{ kind: "steel", power: 20, element: "fire" }],
    };
    const noFire: OrderCard = {
      kind: "standingOrder",
      article: ARTICLE_LIST.find((article) => article.id === "no-fire")!,
    };
    const field = createArticlesField(asRegionId("blackwood"));
    const state = createBattle(7, {
      map: createTerrainMap(6, 4, "field"),
      units: [
        makeUnit(FAST, coord(1, 1), { stats: { ...BASE_STATS, spd: 40 } }),
        makeUnit(SLOW, coord(3, 1), { side: "enemy", stats: { ...BASE_STATS, spd: 1 } }),
        createProvost({ id: asUnitId("provost"), power: "france", at: coord(5, 3) }),
      ],
      abilities: [incendiary],
      orderCards: [noFire],
      rules: {
        field,
        orders: createFieldOrders(field, []),
        unlockedGuardSorties: [],
      },
    });

    const posted = step(state, { kind: "orderCard", unitId: FAST, card: noFire });
    expect(posted.rejection).toBeUndefined();
    expect(posted.state.rules.orders.articles.map((article) => article.id)).toEqual(["no-fire"]);

    // Wait for the same soldier's next turn, then break the company's own order.
    let working = posted.state;
    let acted = false;
    for (let turn = 0; turn < 8 && !acted; turn++) {
      const current = working.currentActorId;
      if (current === null) break;
      if (current === FAST) {
        const result = step(working, {
          kind: "act",
          unitId: FAST,
          abilityId: incendiary.id,
          target: { kind: "unit", unitId: SLOW },
        });
        expect(result.rejection).toBeUndefined();
        expect(result.events.map((event) => event.kind)).toContain("articleBroken");
        working = result.state;
        acted = true;
      } else {
        working = step(working, { kind: "wait", unitId: current }).state;
      }
    }
    expect(acted).toBe(true);
  });

  it("survives a save round-trip with the hand and the changed posting", () => {
    const card: OrderCard = { kind: "standingOrder", article: ARTICLE_LIST[1]! };
    const state = cardBattle({ hand: [card] });
    const played = step(state, { kind: "orderCard", unitId: FAST, card }).state;

    const restored = deserializeBattleState(serializeBattleState(played));
    expect(restored.rules.orders.articles.map((article) => article.id)).toEqual(
      played.rules.orders.articles.map((article) => article.id),
    );
    expect(restored.orderCards).toHaveLength(1);
  });
});

/* --------------------------------------------------------------------------
 * T190 — a General Order is a free order
 *
 * `invokeGeneralOrder` was tested in isolation and the posting is what a battle
 * is judged against, but nothing could invoke a privilege. The interesting part
 * is the price: a General Order is the **company's**, not the soldier's, so it
 * spends a per-battle use and leaves the turn open.
 * ------------------------------------------------------------------------ */

describe("General Orders in a live battle (T190)", () => {
  const WARRANT: GeneralOrder = {
    id: asGeneralOrderId("royal-warrant"),
    name: "Royal Warrant",
    description: "Waive one Article.",
    flavour: "A seal on a piece of paper.",
    uses: 1,
  };

  /** A field under `posting` with `privileges` held. */
  function orderBattle(
    options: {
      readonly privileges?: readonly GeneralOrder[];
      readonly posting?: readonly (typeof ARTICLE_LIST)[number][];
      readonly lawless?: boolean;
    } = {},
  ): BattleState {
    const field =
      options.lawless === true
        ? createNoMansLand(asRegionId("the-highlands"))
        : createArticlesField(asRegionId("blackwood"));
    return createBattle(7, {
      map: createTerrainMap(6, 4, "field"),
      units: [makeUnit(FAST, coord(1, 1)), makeUnit(SLOW, coord(4, 1), { side: "enemy" })],
      generalOrders: options.privileges ?? [WARRANT],
      rules: {
        field,
        orders: createFieldOrders(field, options.posting ?? [ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [],
      },
    });
  }

  it("waives the first Article in force and spends a use", () => {
    const state = orderBattle();
    const article = ARTICLE_LIST[0]!;

    const result = step(state, {
      kind: "generalOrder",
      unitId: FAST,
      orderId: WARRANT.id,
    });

    expect(result.rejection).toBeUndefined();
    const event = result.events.find((entry) => entry.kind === "generalOrderInvoked");
    expect(event).toMatchObject({
      orderId: WARRANT.id,
      articleId: article.id,
      remainingUses: 0,
    });
    expect(result.state.rules.orders.articles).toEqual([]);
  });

  it("leaves the soldier's turn open, so it can still act", () => {
    const incendiary: ActionSpec = {
      id: asAbilityId("burning-shell"),
      mpCost: 0,
      chargeTime: 0,
      range: 5,
      power: 10,
      target: "enemy",
      effects: [{ kind: "steel", power: 10 }],
    };
    const field = createArticlesField(asRegionId("blackwood"));
    const state = createBattle(7, {
      map: createTerrainMap(6, 4, "field"),
      units: [makeUnit(FAST, coord(1, 1)), makeUnit(SLOW, coord(3, 1), { side: "enemy" })],
      abilities: [incendiary],
      generalOrders: [WARRANT],
      rules: {
        field,
        orders: createFieldOrders(field, [ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [],
      },
    });

    const waived = step(state, { kind: "generalOrder", unitId: FAST, orderId: WARRANT.id });
    expect(waived.rejection).toBeUndefined();
    // The privilege did not end the turn: the same soldier still holds it and
    // has spent neither slot.
    expect(waived.state.currentActorId).toBe(FAST);
    expect(waived.state.hasActedThisTurn).toBe(false);
    expect(waived.state.hasMovedThisTurn).toBe(false);

    const acted = step(waived.state, {
      kind: "act",
      unitId: FAST,
      abilityId: incendiary.id,
      target: { kind: "unit", unitId: SLOW },
    });
    expect(acted.rejection).toBeUndefined();
  });

  it("refuses a second invocation once the uses are spent", () => {
    const waived = step(orderBattle({ posting: [ARTICLE_LIST[0]!, ARTICLE_LIST[1]!] }), {
      kind: "generalOrder",
      unitId: FAST,
      orderId: WARRANT.id,
    }).state;

    const again = step(waived, { kind: "generalOrder", unitId: FAST, orderId: WARRANT.id });
    expect(again.rejection?.reason).toBe("general-order-refused");
    expect(again.rejection?.message).toContain("no waivers left");
  });

  it("refuses a privilege the company does not hold", () => {
    const state = orderBattle({ privileges: [] });
    const result = step(state, {
      kind: "generalOrder",
      unitId: FAST,
      orderId: asGeneralOrderId("colonels-discretion"),
    });
    expect(result.rejection?.reason).toBe("unknown-ability");
  });

  it("refuses to waive when no Article is in force", () => {
    const state = orderBattle({ posting: [] });
    const result = step(state, { kind: "generalOrder", unitId: FAST, orderId: WARRANT.id });
    expect(result.rejection?.reason).toBe("general-order-refused");
    expect(result.rejection?.message).toContain("no Article");
  });

  it("refuses every privilege on lawless ground", () => {
    const state = orderBattle({ lawless: true });
    const result = step(state, { kind: "generalOrder", unitId: FAST, orderId: WARRANT.id });
    expect(result.rejection?.reason).toBe("lawless");
  });

  it("survives a save round-trip with the spent uses and the amended posting", () => {
    const state = orderBattle({ posting: [ARTICLE_LIST[0]!, ARTICLE_LIST[1]!] });
    const waived = step(state, { kind: "generalOrder", unitId: FAST, orderId: WARRANT.id }).state;

    const restored = deserializeBattleState(serializeBattleState(waived));
    expect(restored.generalOrders.holdings[0]?.remaining).toBe(0);
    expect(restored.rules.orders.articles.map((article) => article.id)).toEqual(
      waived.rules.orders.articles.map((article) => article.id),
    );
  });
});
