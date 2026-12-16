import { describe, expect, it } from "vitest";

import {
  act,
  cancel,
  canEndTurn,
  chooseAction,
  chooseGuardSortie,
  chooseOrderCard,
  chooseTarget,
  invokeGeneralOrderById,
  chooseVolley,
  commitMarch,
  confirmOrder,
  createBattleController,
  faceOrder,
  holdOrder,
  moveRangeFor,
  pathFor,
  planMove,
  selectUnit,
  setCursor,
  setVolleyHonour,
  turnBudgetFor,
  volley,
  waitOrder,
  type BattleController,
} from "../../src/app/battleController";
import type { GuardSortieSpec } from "../../src/engine/actions/guardSortie";
import type { VolleySpec } from "../../src/engine/actions/volley";
import { createProvost } from "../../src/engine/provost";
import { orderCardsFor } from "../../src/app/battleSetup";
import type { GeneralOrder } from "../../src/engine/rules/generalOrders";
import { ARTICLE_LIST } from "../../src/data/articles";
import {
  createArticlesField,
  createFieldOrders,
  createNoMansLand,
} from "../../src/engine/rules/noMansLand";
import { createBattle, findUnit, step, type BattleState } from "../../src/engine/battle";
import { deserializeBattleState, serializeBattleState } from "../../src/engine/serialize";
import type { ActionSpec } from "../../src/engine/actions/resolve";
import { coord, type Coord } from "../../src/engine/grid";
import {
  asAbilityId,
  asGeneralOrderId,
  asGuardSortieId,
  asPostId,
  asRegionId,
  asUnitId,
  type UnitId,
} from "../../src/engine/ids";
import { createTerrainMap, withTile, type TerrainMap } from "../../src/engine/terrain";
import { createUnit, type Unit, type UnitInit } from "../../src/engine/unit";
import type { StatBlock } from "../../src/data/schema";

/* --------------------------------------------------------------------------
 * T027 — Battle UI state machine
 *
 * These tests pin the task's "done when": **select unit → show move range →
 * move → choose action → target → confirm**, with the UI state exposed for the
 * renderer/overlay. They also pin the guarantees the rest of the app leans on —
 * purity, deterministic replay of an intent sequence, and rejections without
 * mutation — because the controller drives the immutable engine (`agents.md`
 * §2, §7).
 * ------------------------------------------------------------------------ */

const ACTOR = asUnitId("unit-actor");
const FOE = asUnitId("unit-foe");
const FOE_AT: Coord = coord(4, 0);

const BASE_STATS: StatBlock = {
  hp: 60,
  mp: 20,
  atk: 12,
  def: 8,
  mag: 4,
  res: 6,
  spd: 30,
  move: 4,
  jump: 2,
};

const RIFLE: ActionSpec = {
  id: asAbilityId("rifle-volley"),
  mpCost: 5,
  chargeTime: 0,
  range: 5,
  power: 100,
};
const ADVANCE: ActionSpec = {
  id: asAbilityId("bayonet-charge"),
  mpCost: 0,
  chargeTime: 0,
  range: 1,
  power: 90,
};
const EXPENSIVE: ActionSpec = {
  id: asAbilityId("grand-barrage"),
  mpCost: 999,
  chargeTime: 0,
  range: 8,
  power: 120,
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

function makeBattle(
  abilities: readonly ActionSpec[] = [RIFLE, ADVANCE],
  map: TerrainMap = MAP,
): BattleState {
  return createBattle(1815, {
    map,
    units: [
      makeUnit(ACTOR, coord(0, 0)),
      makeUnit(FOE, FOE_AT, { side: "enemy", stats: { ...BASE_STATS, spd: 0 } }),
    ],
    abilities,
  });
}

/** A controller with the acting soldier already selected. */
function selected(
  abilities: readonly ActionSpec[] = [RIFLE, ADVANCE],
  map: TerrainMap = MAP,
): BattleController {
  return selectUnit(createBattleController(makeBattle(abilities, map)), ACTOR);
}

/* --------------------------------------------------------------------------
 * Creation
 * ------------------------------------------------------------------------ */

describe("createBattleController", () => {
  it("starts the battle and exposes the opening events", () => {
    const controller = createBattleController(makeBattle());

    expect(controller.phase).toBe("select");
    expect(controller.battle.started).toBe(true);
    expect(controller.battle.currentActorId).toBe(ACTOR);
    expect(controller.selectedUnitId).toBeNull();
    expect(controller.lastEvents.map((event) => event.kind)).toEqual([
      "battleStarted",
      "unitDeployed",
      "unitDeployed",
      "turnStarted",
    ]);
    expect(controller.lastRejection).toBeNull();
  });

  it("reports a finished battle as finished", () => {
    const finished: BattleState = {
      ...makeBattle(),
      phase: "finished",
      outcome: "companyVictory",
    };
    expect(createBattleController(finished).phase).toBe("finished");
  });
});

/* --------------------------------------------------------------------------
 * Selection
 * ------------------------------------------------------------------------ */

describe("selectUnit", () => {
  it("unlocks the move range and the action menu for the acting soldier", () => {
    const controller = selected();

    expect(controller.phase).toBe("command");
    expect(controller.canAct).toBe(true);
    expect(controller.selectedUnitId).toBe(ACTOR);
    expect(controller.moveRange.length).toBeGreaterThan(1);
    expect(controller.moveRange.some((tile) => tile.at.x === 2 && tile.at.y === 0)).toBe(true);
    expect(controller.actions.map((action) => action.id)).toEqual([RIFLE.id, ADVANCE.id]);
    expect(controller.actions.every((action) => action.affordable)).toBe(true);
  });

  it("excludes tiles another soldier holds from the move range", () => {
    const controller = selected();
    expect(
      controller.moveRange.some((tile) => tile.at.x === FOE_AT.x && tile.at.y === FOE_AT.y),
    ).toBe(false);
  });

  it("selects a soldier whose turn it is not as read-only", () => {
    const controller = selectUnit(createBattleController(makeBattle()), FOE);

    expect(controller.phase).toBe("command");
    expect(controller.canAct).toBe(false);
    expect(controller.moveRange).toEqual([]);
    expect(controller.actions).toEqual([]);
  });

  it("refuses an unknown soldier without changing the phase", () => {
    const controller = selectUnit(createBattleController(makeBattle()), asUnitId("ghost"));

    expect(controller.lastRejection?.reason).toBe("unknown-unit");
    expect(controller.phase).toBe("select");
  });
});

/* --------------------------------------------------------------------------
 * Move range queries
 * ------------------------------------------------------------------------ */

describe("move range queries", () => {
  it("exposes moveRangeFor and pathFor as reusable helpers", () => {
    const battle = makeBattle();
    const actor = findUnit(battle, ACTOR);
    if (actor === undefined) throw new Error("actor missing");

    expect(moveRangeFor(battle, actor).some((tile) => tile.at.x === 2 && tile.at.y === 0)).toBe(
      true,
    );
    expect(pathFor(battle, actor, coord(2, 0))?.at(-1)).toEqual(coord(2, 0));
  });

  it("returns null for a destination behind impassable terrain", () => {
    const walled = withTile(MAP, coord(1, 0), "wall");
    const battle = makeBattle([RIFLE], walled);
    const actor = findUnit(battle, ACTOR);
    if (actor === undefined) throw new Error("actor missing");

    expect(pathFor(battle, actor, coord(1, 0))).toBeNull();
  });
});

/* --------------------------------------------------------------------------
 * Move planning
 * ------------------------------------------------------------------------ */

describe("move planning", () => {
  it("previews a path and commits it as exactly one move command", () => {
    let controller = selected();
    controller = planMove(controller, coord(2, 0));

    expect(controller.phase).toBe("move");
    expect(controller.pendingPath?.[0]).toEqual(coord(0, 0));
    expect(controller.pendingPath?.at(-1)).toEqual(coord(2, 0));
    expect(controller.cursor).toEqual(coord(2, 0));

    controller = commitMarch(controller);

    expect(controller.lastRejection).toBeNull();
    // The march leaves the same soldier's turn open: back in `command`, still
    // selected, with the move range spent and the action menu available (T138).
    expect(controller.phase).toBe("command");
    expect(controller.selectedUnitId).toBe(ACTOR);
    expect(controller.canAct).toBe(true);
    expect(controller.pendingPath).toBeNull();
    expect(controller.moveRange).toEqual([]);
    expect(controller.actions.map((action) => action.id)).toEqual([RIFLE.id, ADVANCE.id]);
    expect(controller.battle.currentActorId).toBe(ACTOR);
    expect(controller.battle.hasMovedThisTurn).toBe(true);
    expect(findUnit(controller.battle, ACTOR)?.at).toEqual(coord(2, 0));

    expect(controller.lastCommands.map((entry) => entry.kind)).toEqual(["move"]);
    const command = controller.lastCommands[0];
    expect(command.kind).toBe("move");
    if (command.kind === "move") {
      expect(command.unitId).toBe(ACTOR);
      expect(command.path.at(-1)).toEqual(coord(2, 0));
    }
    const kinds = controller.lastEvents.map((event) => event.kind);
    expect(kinds).toContain("moved");
    expect(kinds).not.toContain("turnEnded");
  });

  it("commits a previewed march through confirmOrder without closing the turn", () => {
    const controller = confirmOrder(planMove(selected(), coord(2, 0)));

    expect(controller.lastRejection).toBeNull();
    expect(controller.lastCommands.map((entry) => entry.kind)).toEqual(["move"]);
    expect(controller.phase).toBe("command");
    expect(controller.selectedUnitId).toBe(ACTOR);
    expect(controller.lastEvents.map((event) => event.kind)).not.toContain("turnEnded");
  });

  it("refuses a destination blocked by impassable terrain", () => {
    const walled = withTile(MAP, coord(1, 0), "wall");
    const controller = planMove(selected([RIFLE, ADVANCE], walled), coord(1, 0));

    expect(controller.lastRejection?.reason).toBe("illegal-move");
    expect(controller.phase).toBe("command");
    expect(controller.pendingPath).toBeNull();
  });

  it("refuses a move planned by a soldier whose turn it is not", () => {
    const readOnly = selectUnit(createBattleController(makeBattle()), FOE);
    expect(planMove(readOnly, coord(3, 0)).lastRejection?.reason).toBe("not-your-turn");
  });
});

/* --------------------------------------------------------------------------
 * Action targeting
 * ------------------------------------------------------------------------ */

describe("action targeting", () => {
  it("aims an action, exposes target tiles, and commits it", () => {
    let controller = selected();
    controller = chooseAction(controller, RIFLE.id);

    expect(controller.phase).toBe("target");
    expect(controller.pendingActionId).toBe(RIFLE.id);
    expect(controller.targetTiles).toContainEqual(FOE_AT);

    controller = chooseTarget(controller, { kind: "unit", unitId: FOE });
    expect(controller.phase).toBe("confirm");
    expect(controller.pendingTarget).toEqual({ kind: "unit", unitId: FOE });

    controller = confirmOrder(controller);

    expect(controller.lastRejection).toBeNull();
    expect(findUnit(controller.battle, ACTOR)?.mp).toBe(20 - RIFLE.mpCost);
    const kinds = controller.lastEvents.map((event) => event.kind);
    expect(kinds).toContain("abilityUsed");
    expect(kinds).toContain("abilityResolved");
    expect(kinds).toContain("turnEnded");
  });

  it("refuses an action the soldier cannot afford", () => {
    let controller = selected([EXPENSIVE]);
    controller = chooseAction(controller, EXPENSIVE.id);

    expect(controller.lastRejection?.reason).toBe("insufficient-elan");
    expect(controller.phase).toBe("command");
    expect(controller.pendingActionId).toBeNull();
  });

  it("refuses to stage an action while a march is only previewed", () => {
    const previewed = planMove(selected(), coord(2, 0));
    expect(previewed.phase).toBe("move");

    const refused = chooseAction(previewed, RIFLE.id);
    expect(refused.lastRejection?.reason).toBe("unsupported");
    expect(refused.lastRejection?.message).toContain("march");
    // The preview is not silently folded into the plan.
    expect(refused.phase).toBe("move");
    expect(refused.pendingActionId).toBeNull();
    expect(refused.pendingPath).toEqual(previewed.pendingPath);
    expect(refused.lastCommands).toEqual([]);
  });

  it("derives target tiles from the committed tile, not the preview", () => {
    // From the starting tile (0, 0) this far tile is out of the rifle's reach.
    const before = chooseAction(selected(), RIFLE.id);
    expect(before.targetTiles).not.toContainEqual(coord(4, 3));

    // Preview only: no targeting tiles are derived from the previewed path.
    const previewed = planMove(selected(), coord(2, 0));
    expect(chooseAction(previewed, RIFLE.id).phase).toBe("move");

    // Commit the march, then aim: reach comes from the soldier's new tile.
    const committed = commitMarch(previewed);
    expect(findUnit(committed.battle, ACTOR)?.at).toEqual(coord(2, 0));
    const aimed = chooseAction(committed, RIFLE.id);
    expect(aimed.phase).toBe("target");
    expect(aimed.targetTiles).toContainEqual(coord(4, 3));
  });

  it("refuses an action this battle does not know", () => {
    const controller = chooseAction(selected(), asAbilityId("unknown-action"));
    expect(controller.lastRejection?.reason).toBe("unknown-ability");
  });

  it("aims, targets and confirms an action in one call", () => {
    const controller = act(selected(), RIFLE.id, { kind: "unit", unitId: FOE });

    expect(controller.lastRejection).toBeNull();
    expect(findUnit(controller.battle, ACTOR)?.mp).toBe(20 - RIFLE.mpCost);
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["act"]);
  });
});

/* --------------------------------------------------------------------------
 * The full turn flow
 * ------------------------------------------------------------------------ */

describe("the full turn flow", () => {
  it("marches, then acts from the committed tile as two separate dispatches", () => {
    let controller = createBattleController(makeBattle());
    expect(controller.phase).toBe("select");

    controller = selectUnit(controller, ACTOR);
    expect(controller.phase).toBe("command");
    expect(controller.moveRange.length).toBeGreaterThan(1);

    // Move: preview, then commit the march on its own (T138).
    controller = planMove(controller, coord(1, 0));
    expect(controller.phase).toBe("move");
    expect(controller.pendingPath?.at(-1)).toEqual(coord(1, 0));

    controller = confirmOrder(controller);
    expect(controller.lastRejection).toBeNull();
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["move"]);
    expect(controller.phase).toBe("command");
    expect(controller.selectedUnitId).toBe(ACTOR);
    expect(findUnit(controller.battle, ACTOR)?.at).toEqual(coord(1, 0));

    // Act: aimed and confirmed from the tile the soldier now occupies.
    controller = chooseAction(controller, RIFLE.id);
    expect(controller.phase).toBe("target");
    expect(controller.targetTiles).toContainEqual(FOE_AT);

    controller = chooseTarget(controller, { kind: "unit", unitId: FOE });
    expect(controller.phase).toBe("confirm");

    controller = confirmOrder(controller);
    expect(controller.lastRejection).toBeNull();

    const actor = findUnit(controller.battle, ACTOR);
    expect(actor?.at).toEqual(coord(1, 0));
    expect(actor?.mp).toBe(20 - RIFLE.mpCost);

    // The action is one `act` command; the march was a separate dispatch, so
    // the human path never emits `[move, act]` in one batch (T139).
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["act"]);
    const kinds = controller.lastEvents.map((event) => event.kind);
    expect(kinds).not.toContain("moved");
    expect(kinds).toContain("abilityUsed");
    expect(kinds).toContain("abilityResolved");
    expect(kinds).toContain("turnEnded");
    expect(controller.battle.hasMovedThisTurn).toBe(false);
  });

  it("never bundles a march and an action into one dispatch", () => {
    const dispatches: string[][] = [];
    const record = (controller: BattleController): BattleController => {
      dispatches.push(controller.lastCommands.map((command) => command.kind));
      return controller;
    };

    let controller = selectUnit(createBattleController(makeBattle()), ACTOR);
    controller = planMove(controller, coord(2, 0));

    // Every action intent while the march is previewed is refused without a
    // dispatch and without staging anything.
    const refused = [
      chooseAction(controller, RIFLE.id),
      chooseAction(controller, ADVANCE.id),
      act(controller, RIFLE.id, { kind: "unit", unitId: FOE }),
      chooseTarget(controller, { kind: "self" }),
    ];
    for (const intent of refused) {
      expect(intent.lastRejection).not.toBeNull();
      expect(intent.lastCommands).toEqual([]);
      expect(intent.pendingActionId).toBeNull();
      expect(intent.phase).toBe("move");
    }

    controller = record(confirmOrder(controller));
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["move"]);

    controller = chooseAction(controller, RIFLE.id);
    controller = chooseTarget(controller, { kind: "unit", unitId: FOE });
    record(confirmOrder(controller));

    expect(dispatches).toEqual([["move"], ["act"]]);
    expect(dispatches.some((kinds) => kinds.includes("move") && kinds.includes("act"))).toBe(false);
  });
});

/* --------------------------------------------------------------------------
 * T127 — per-turn action budget
 * ------------------------------------------------------------------------ */

describe("per-turn action budget (T127)", () => {
  it("commits the two-step move-and-act flow and clears the budget", () => {
    let controller = createBattleController(makeBattle());
    controller = selectUnit(controller, ACTOR);
    controller = planMove(controller, coord(1, 0));
    controller = confirmOrder(controller);
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["move"]);
    controller = chooseAction(controller, RIFLE.id);
    controller = chooseTarget(controller, { kind: "unit", unitId: FOE });
    controller = confirmOrder(controller);

    expect(controller.lastRejection).toBeNull();
    expect(controller.lastCommands.map((command) => command.kind)).toEqual(["act"]);
    expect(controller.battle.hasMovedThisTurn).toBe(false);
    expect(controller.battle.hasActedThisTurn).toBe(false);
  });

  it("hides the move range and refuses a second march once the move is spent", () => {
    const battle = makeBattle();
    const actor = battle.currentActorId as UnitId;
    // A native move leaves the turn open (T115); hand that mid-turn state to a
    // fresh controller, as a save/load would.
    const moved = step(battle, {
      kind: "move",
      unitId: actor,
      path: [coord(0, 0), coord(1, 0)],
    }).state;
    expect(moved.hasMovedThisTurn).toBe(true);

    const controller = selectUnit(createBattleController(moved), actor);
    expect(controller.canAct).toBe(true);
    expect(controller.moveRange).toEqual([]);
    expect(planMove(controller, coord(2, 0)).lastRejection?.reason).toBe("already-moved");
  });
});

/* --------------------------------------------------------------------------
 * T141 — the controller exposes the engine's turn budget
 *
 * The overlay must offer exactly the orders `validateCommand` would accept:
 * move-once and act-once are derived from the same flags, so a mid-turn save
 * (after a march or after an extra/free action) can never reopen a spent slot.
 * ------------------------------------------------------------------------ */

describe("turn budget (T141)", () => {
  it("reports an untouched budget before a soldier is selected", () => {
    const controller = createBattleController(makeBattle());
    expect(controller.turnBudget).toEqual({
      hasMoved: false,
      hasActed: false,
      canMove: false,
      canAct: false,
    });
    expect(turnBudgetFor(controller.battle, null)).toEqual(controller.turnBudget);
  });

  it("opens both slots on a fresh turn and uses them to build moveRange/actions", () => {
    const controller = selected();
    expect(controller.turnBudget).toEqual({
      hasMoved: false,
      hasActed: false,
      canMove: true,
      canAct: true,
    });
    expect(controller.canMove).toBe(true);
    expect(controller.canAct).toBe(true);
    expect(controller.moveRange.length).toBeGreaterThan(1);
    expect(controller.actions.length).toBeGreaterThan(0);
  });

  it("hides the action menu and refuses an act once the act slot is spent", () => {
    const battle = createBattleController(makeBattle()).battle;
    const actor = battle.currentActorId as UnitId;
    // A mid-turn state whose act slot is already spent — what a free/extra
    // action or an AI-authored partial turn leaves behind (T141).
    const spent: BattleState = { ...battle, hasActedThisTurn: true };

    const controller = selectUnit(createBattleController(spent), actor);
    expect(controller.turnBudget).toEqual({
      hasMoved: false,
      hasActed: true,
      canMove: true,
      canAct: false,
    });
    expect(controller.canAct).toBe(false);
    expect(controller.actions).toEqual([]);
    // The move slot is still open, so the range stays visible and the engine
    // would accept a march.
    expect(controller.canMove).toBe(true);
    expect(controller.moveRange.length).toBeGreaterThan(1);
    expect(chooseAction(controller, RIFLE.id).lastRejection?.reason).toBe("already-acted");
    expect(act(controller, RIFLE.id, { kind: "unit", unitId: FOE }).lastRejection?.reason).toBe(
      "already-acted",
    );

    // The free orders can always close the turn.
    expect(canEndTurn(controller)).toBe(true);
    const ended = waitOrder(controller);
    expect(ended.lastRejection).toBeNull();
    expect(ended.lastCommands.map((command) => command.kind)).toEqual(["wait"]);
  });

  it("reports an untouched budget for a soldier whose turn it is not", () => {
    const controller = selectUnit(createBattleController(makeBattle()), FOE);
    expect(controller.turnBudget).toEqual({
      hasMoved: false,
      hasActed: false,
      canMove: false,
      canAct: false,
    });
    expect(controller.canMove).toBe(false);
    expect(controller.canAct).toBe(false);
  });

  it("restores a mid-turn save with the same budget the engine enforces", () => {
    const battle = makeBattle();
    const actor = battle.currentActorId as UnitId;
    const moved = step(battle, {
      kind: "move",
      unitId: actor,
      path: [coord(0, 0), coord(1, 0)],
    }).state;

    const restored = deserializeBattleState(serializeBattleState(moved));
    const controller = selectUnit(createBattleController(restored), actor);

    expect(controller.turnBudget).toEqual({
      hasMoved: true,
      hasActed: false,
      canMove: false,
      canAct: true,
    });
    expect(controller.moveRange).toEqual([]);
    expect(controller.actions.length).toBeGreaterThan(0);
    expect(planMove(controller, coord(2, 0)).lastRejection?.reason).toBe("already-moved");

    // The still-open act slot is offered and accepted from the new tile.
    const acted = act(controller, RIFLE.id, { kind: "unit", unitId: FOE });
    expect(acted.lastRejection).toBeNull();
    expect(acted.lastCommands.map((command) => command.kind)).toEqual(["act"]);
  });
});

/* --------------------------------------------------------------------------
 * Orders without a target
 * ------------------------------------------------------------------------ */

describe("orders without a target", () => {
  it("dispatches wait, hold and face for the acting soldier", () => {
    const base = selected();

    const waited = waitOrder(base);
    expect(waited.lastCommands[0]?.kind).toBe("wait");
    expect(waited.lastEvents.map((event) => event.kind)).toContain("turnEnded");

    const held = holdOrder(base);
    expect(held.lastCommands[0]?.kind).toBe("hold");
    expect(held.lastEvents.map((event) => event.kind)).toContain("conditionApplied");

    const faced = faceOrder(base, "east");
    expect(faced.lastCommands[0]?.kind).toBe("face");
    expect(findUnit(faced.battle, ACTOR)?.facing).toBe("east");
  });

  it("refuses orders from a soldier whose turn it is not", () => {
    const readOnly = selectUnit(createBattleController(makeBattle()), FOE);
    expect(waitOrder(readOnly).lastRejection?.reason).toBe("not-your-turn");
  });
});

/* --------------------------------------------------------------------------
 * End Turn (T140)
 * ------------------------------------------------------------------------ */

describe("End Turn", () => {
  it("is offered only while the selected soldier owns an open turn", () => {
    expect(canEndTurn(selected())).toBe(true);
    expect(canEndTurn(planMove(selected(), coord(1, 0)))).toBe(true);

    const aimed = chooseAction(selected(), RIFLE.id);
    expect(canEndTurn(aimed)).toBe(false);
    expect(canEndTurn(chooseTarget(aimed, { kind: "self" }))).toBe(false);

    const finished: BattleState = { ...makeBattle(), phase: "finished" };
    expect(canEndTurn(createBattleController(finished))).toBe(false);
    expect(canEndTurn(selectUnit(createBattleController(makeBattle()), FOE))).toBe(false);
  });

  it("passes after a march with exactly one wait and no further move or act", () => {
    const marched = commitMarch(planMove(selected(), coord(1, 0)));
    expect(marched.phase).toBe("command");
    expect(marched.lastCommands.map((command) => command.kind)).toEqual(["move"]);

    const ended = waitOrder(marched);
    expect(ended.lastCommands.map((command) => command.kind)).toEqual(["wait"]);
    const kinds = ended.lastEvents.map((event) => event.kind);
    expect(kinds).toContain("turnEnded");
    expect(kinds).not.toContain("moved");
    expect(kinds).not.toContain("abilityResolved");
    // The tempo clock moved on even when the only other soldier never charges.
    expect(ended.battle.tempo.tick).toBeGreaterThan(marched.battle.tempo.tick);
    expect(ended.phase).toBe("select");
  });

  it("passes a previewed march without committing it", () => {
    const previewed = planMove(selected(), coord(2, 0));
    expect(previewed.phase).toBe("move");

    const ended = waitOrder(previewed);
    expect(ended.lastCommands.map((command) => command.kind)).toEqual(["wait"]);
    expect(ended.lastEvents.map((event) => event.kind)).not.toContain("moved");
  });
});

/* --------------------------------------------------------------------------
 * Backing out
 * ------------------------------------------------------------------------ */

describe("cancel", () => {
  it("steps back through the phases and clears the plan", () => {
    let controller = selected();
    controller = chooseAction(controller, RIFLE.id);
    controller = chooseTarget(controller, { kind: "self" });
    expect(controller.phase).toBe("confirm");

    controller = cancel(controller);
    expect(controller.phase).toBe("target");

    controller = cancel(controller);
    expect(controller.phase).toBe("command");
    expect(controller.pendingActionId).toBeNull();

    controller = cancel(controller);
    expect(controller.phase).toBe("select");
    expect(controller.selectedUnitId).toBeNull();
  });

  it("backs out of a previewed march without staging its action", () => {
    let controller = planMove(selected(), coord(2, 0));
    expect(controller.phase).toBe("move");

    controller = cancel(controller);
    expect(controller.phase).toBe("command");
    expect(controller.pendingPath).toBeNull();
    expect(controller.pendingActionId).toBeNull();
    expect(controller.lastCommands).toEqual([]);
    expect(findUnit(controller.battle, ACTOR)?.at).toEqual(coord(0, 0));
  });
});

/* --------------------------------------------------------------------------
 * Cursor, purity and determinism
 * ------------------------------------------------------------------------ */

describe("cursor, purity and determinism", () => {
  it("moves the cursor and ignores off-grid tiles", () => {
    const controller = selected();
    expect(setCursor(controller, coord(2, 1)).cursor).toEqual(coord(2, 1));
    expect(setCursor(controller, coord(99, 99)).cursor).toBeNull();
    expect(setCursor(controller, null).cursor).toBeNull();
  });

  it("does not mutate the input controller", () => {
    const controller = selected();
    const before = JSON.stringify(controller);

    planMove(controller, coord(1, 0));
    chooseAction(controller, RIFLE.id);
    setCursor(controller, coord(3, 3));

    expect(JSON.stringify(controller)).toBe(before);
  });

  it("replays the same intent sequence to an identical battle", () => {
    const run = (): string => {
      let controller = selected();
      controller = planMove(controller, coord(1, 0));
      controller = confirmOrder(controller);
      controller = chooseAction(controller, RIFLE.id);
      controller = chooseTarget(controller, { kind: "unit", unitId: FOE });
      controller = confirmOrder(controller);
      return JSON.stringify(controller.battle);
    };
    expect(run()).toBe(run());
  });

  it("exposes a JSON-serialisable controller", () => {
    const controller = selected();
    expect(JSON.parse(JSON.stringify(controller))).toEqual(controller);
  });
});

/* --------------------------------------------------------------------------
 * T178 — the Honour orders from the controller
 *
 * T177 made a Volley and a Guard Sortie legal commands; the controller still
 * had no intent that could build either, so the Orders band could not offer
 * them. These tests pin the staged plan, the Honour commitment and the exact
 * command each one dispatches.
 * ------------------------------------------------------------------------ */

const MASSED_VOLLEY: VolleySpec = {
  id: asAbilityId("massed-volley"),
  mpCost: 0,
  chargeTime: 0,
  range: 5,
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

/** A battle with the Honour orders catalogued, a Provost and a full posting. */
function honourBattle(options: {
  readonly honour: number;
  readonly unlocked?: readonly string[];
  readonly withGuardSortie?: boolean;
}): BattleState {
  const field = createArticlesField(asRegionId("blackwood"));
  return createBattle(1815, {
    map: MAP,
    units: [
      makeUnit(ACTOR, coord(0, 0), { judgePoints: options.honour }),
      makeUnit(FOE, coord(3, 0), { side: "enemy", stats: { ...BASE_STATS, spd: 0 } }),
      createProvost({ id: asUnitId("provost"), power: "france", at: coord(5, 3) }),
    ],
    abilities: [RIFLE, ADVANCE],
    volleys: [MASSED_VOLLEY],
    guardSorties: options.withGuardSortie === false ? [] : [OLD_GUARD],
    rules: {
      field,
      orders: createFieldOrders(field, []),
      unlockedGuardSorties: (options.unlocked ?? ["old-guard"]).map((id) => asGuardSortieId(id)),
    },
  });
}

function honourController(options: Parameters<typeof honourBattle>[0]): BattleController {
  return selectUnit(createBattleController(honourBattle(options)), ACTOR);
}

describe("the Honour orders (T178)", () => {
  it("offers the battle's Volleys and Guard Sorties on a fresh turn", () => {
    const controller = honourController({ honour: 3 });
    expect(controller.volleys.map((option) => option.id)).toEqual(["massed-volley"]);
    expect(controller.volleys[0]?.affordable).toBe(true);
    expect(controller.volleys[0]?.honourCap).toBe(3);
    expect(controller.guardSorties.map((option) => option.id)).toEqual(["old-guard"]);
    // Three Honour is short of the fixed ten, so the formation is listed but
    // not callable — the player can see what the story will give them.
    expect(controller.guardSorties[0]?.affordable).toBe(false);
    expect(controller.guardSorties[0]?.honourHave).toBe(3);
    expect(controller.guardSorties[0]?.unlocked).toBe(true);
    expect(controller.guardSorties[0]?.name).toBe("The Old Guard");
  });

  it("offers no Volley to a soldier with no Honour", () => {
    const controller = honourController({ honour: 0 });
    expect(controller.volleys).toHaveLength(1);
    expect(controller.volleys[0]?.affordable).toBe(false);
  });

  it("stages a Volley with one Honour and lets the player raise it", () => {
    const staged = chooseVolley(honourController({ honour: 3 }), MASSED_VOLLEY.id);
    expect(staged.phase).toBe("target");
    expect(staged.pendingKind).toBe("volley");
    expect(staged.pendingHonour).toBe(1);
    expect(staged.targetTiles.length).toBeGreaterThan(0);

    expect(setVolleyHonour(staged, 3).pendingHonour).toBe(3);
    // The commitment is clamped to the pool, and never below one.
    expect(setVolleyHonour(staged, 99).pendingHonour).toBe(3);
    expect(setVolleyHonour(staged, 0).pendingHonour).toBe(1);
  });

  it("dispatches one `volley` command and spends the Honour", () => {
    const fired = volley(
      honourController({ honour: 3 }),
      MASSED_VOLLEY.id,
      { kind: "unit", unitId: FOE },
      2,
    );

    expect(fired.lastRejection).toBeNull();
    expect(fired.lastCommands).toEqual([
      {
        kind: "volley",
        unitId: ACTOR,
        abilityId: MASSED_VOLLEY.id,
        target: { kind: "unit", unitId: FOE },
        honour: 2,
      },
    ]);
    expect(findUnit(fired.battle, ACTOR)?.judgePoints).toBe(1);
    expect(fired.lastEvents.map((event) => event.kind)).toContain("volleyStarted");
  });

  it("refuses a Volley the soldier cannot fund", () => {
    const refused = chooseVolley(honourController({ honour: 0 }), MASSED_VOLLEY.id);
    expect(refused.lastRejection?.reason).toBe("insufficient-honour");
    expect(refused.phase).toBe("command");
  });

  it("stages a Guard Sortie with no targeting step and dispatches it", () => {
    const staged = chooseGuardSortie(
      honourController({ honour: 10 }),
      asGuardSortieId("old-guard"),
    );
    expect(staged.phase).toBe("confirm");
    expect(staged.pendingKind).toBe("guardSortie");
    expect(staged.pendingGuardSortieId).toBe("old-guard");

    const called = confirmOrder(staged);
    expect(called.lastRejection).toBeNull();
    expect(called.lastCommands).toEqual([
      { kind: "guardSortie", unitId: ACTOR, guardSortieId: asGuardSortieId("old-guard") },
    ]);
    expect(findUnit(called.battle, ACTOR)?.judgePoints).toBe(0);
    expect(called.lastEvents.map((event) => event.kind)).toContain("guardSortieCalled");
  });

  it("refuses a formation the story has not unlocked, and one too dear to call", () => {
    const locked = chooseGuardSortie(
      honourController({ honour: 10, unlocked: [] }),
      asGuardSortieId("old-guard"),
    );
    expect(locked.lastRejection?.reason).toBe("guard-sortie-locked");

    const short = chooseGuardSortie(honourController({ honour: 9 }), asGuardSortieId("old-guard"));
    expect(short.lastRejection?.reason).toBe("insufficient-honour");
  });

  it("backs out of a Guard Sortie confirm to the orders list", () => {
    const staged = chooseGuardSortie(
      honourController({ honour: 10 }),
      asGuardSortieId("old-guard"),
    );
    const backed = cancel(staged);
    expect(backed.phase).toBe("command");
    expect(backed.pendingKind).toBeNull();
    expect(backed.pendingGuardSortieId).toBeNull();
  });

  it("drops the commitment when a Volley aim is cancelled", () => {
    const staged = chooseVolley(honourController({ honour: 3 }), MASSED_VOLLEY.id);
    const raised = setVolleyHonour(staged, 3);
    const backed = cancel(raised);
    expect(backed.phase).toBe("command");
    expect(backed.pendingKind).toBeNull();
    expect(backed.pendingHonour).toBe(0);
  });

  it("refuses both Honour orders once the act slot is spent", () => {
    // The controller's budget mirrors the engine's own flags (T141); a turn with
    // no act left must offer neither a Volley nor a formation.
    const fresh = honourController({ honour: 10 });
    const spent: BattleController = {
      ...fresh,
      turnBudget: { ...fresh.turnBudget, canAct: false },
    };
    expect(chooseVolley(spent, MASSED_VOLLEY.id).lastRejection?.reason).toBe("already-acted");
    expect(chooseGuardSortie(spent, asGuardSortieId("old-guard")).lastRejection?.reason).toBe(
      "already-acted",
    );
  });
});

/* --------------------------------------------------------------------------
 * T188 — the order cards from the controller
 *
 * T184 made the card a legal command; the controller had no intent that could
 * build one, so the Orders band could not offer it. These tests pin the hand,
 * its playability verdicts and the exact command a confirmed card dispatches.
 * ------------------------------------------------------------------------ */

describe("the order cards (T188)", () => {
  /** A battle with the authored hand and `posting` in force. */
  function cardBattle(
    options: {
      readonly posting?: readonly (typeof ARTICLE_LIST)[number][];
      readonly lawless?: boolean;
    } = {},
  ): BattleState {
    const field =
      options.lawless === true
        ? createNoMansLand(asRegionId("the-highlands"))
        : createArticlesField(asRegionId("blackwood"));
    return createBattle(1815, {
      map: MAP,
      units: [makeUnit(ACTOR, coord(0, 0)), makeUnit(FOE, coord(4, 0), { side: "enemy" })],
      abilities: [RIFLE],
      orderCards: orderCardsFor(),
      rules: {
        field,
        orders: createFieldOrders(field, options.posting ?? []),
        unlockedGuardSorties: [],
      },
    });
  }

  function controllerFor(options: Parameters<typeof cardBattle>[0] = {}): BattleController {
    return selectUnit(createBattleController(cardBattle(options)), ACTOR);
  }

  it("offers the hand with the engine's verdict on each card", () => {
    const controller = controllerFor();
    expect(controller.orderCards.length).toBeGreaterThan(0);
    // The standing order posts an Article the empty posting does not carry.
    const standing = controller.orderCards.find((option) => option.card.kind === "standingOrder");
    expect(standing?.refusal).toBeNull();
    expect(standing?.name).toBeTruthy();
    // Every counter-order names an Article that is not in force.
    for (const strike of controller.orderCards.filter((o) => o.card.kind === "counterOrder")) {
      expect(strike.refusal).toBe("not-active");
    }
  });

  it("stages a card with no targeting step and dispatches it", () => {
    const controller = controllerFor();
    const index = controller.orderCards.findIndex((option) => option.refusal === null);
    const staged = chooseOrderCard(controller, index);

    expect(staged.phase).toBe("confirm");
    expect(staged.pendingKind).toBe("orderCard");
    expect(staged.pendingOrderCard).not.toBeNull();

    const played = confirmOrder(staged);
    expect(played.lastRejection).toBeNull();
    expect(played.lastCommands).toEqual([
      { kind: "orderCard", unitId: ACTOR, card: staged.pendingOrderCard },
    ]);
    expect(played.lastEvents.map((event) => event.kind)).toContain("ordersCardPlayed");
    expect(played.battle.rules.orders.articles.length).toBe(1);
  });

  it("refuses a card the posting cannot take, with the engine's reason", () => {
    const controller = controllerFor();
    const index = controller.orderCards.findIndex((option) => option.refusal !== null);
    const refused = chooseOrderCard(controller, index);
    expect(refused.lastRejection?.reason).toBe("order-card-refused");
    expect(refused.phase).toBe("command");
  });

  it("refuses every card on lawless ground", () => {
    const controller = controllerFor({ lawless: true });
    expect(controller.orderCards.every((option) => option.refusal === "lawless")).toBe(true);
    const refused = chooseOrderCard(controller, 0);
    expect(refused.lastRejection?.reason).toBe("lawless");
  });

  it("backs out of a staged card to the orders list", () => {
    const controller = controllerFor();
    const staged = chooseOrderCard(controller, 0);
    const backed = cancel(staged);
    expect(backed.phase).toBe("command");
    expect(backed.pendingKind).toBeNull();
    expect(backed.pendingOrderCard).toBeNull();
  });
});

/* --------------------------------------------------------------------------
 * T191 — General Orders from the controller
 *
 * T190 made the privilege a legal command; the controller had no intent that
 * could issue one. The privilege is free, so these tests also pin that it is
 * offered and dispatched without spending the soldier's turn.
 * ------------------------------------------------------------------------ */

describe("the General Orders (T191)", () => {
  const WARRANT: GeneralOrder = {
    id: asGeneralOrderId("royal-warrant"),
    name: "Royal Warrant",
    description: "Waive one Article.",
    flavour: "A seal on a piece of paper.",
    uses: 1,
  };

  function orderController(
    options: {
      readonly privileges?: readonly GeneralOrder[];
      readonly posting?: readonly (typeof ARTICLE_LIST)[number][];
      readonly lawless?: boolean;
    } = {},
  ): BattleController {
    const field =
      options.lawless === true
        ? createNoMansLand(asRegionId("the-highlands"))
        : createArticlesField(asRegionId("blackwood"));
    const battle = createBattle(1815, {
      map: MAP,
      units: [makeUnit(ACTOR, coord(0, 0)), makeUnit(FOE, coord(4, 0), { side: "enemy" })],
      abilities: [RIFLE],
      generalOrders: options.privileges ?? [WARRANT],
      rules: {
        field,
        orders: createFieldOrders(field, options.posting ?? [ARTICLE_LIST[0]!]),
        unlockedGuardSorties: [],
      },
    });
    return selectUnit(createBattleController(battle), ACTOR);
  }

  it("offers the privilege with its uses and the Article it would waive", () => {
    const controller = orderController();
    expect(controller.generalOrders).toHaveLength(1);
    const [option] = controller.generalOrders;
    expect(option?.name).toBe("Royal Warrant");
    expect(option?.remaining).toBe(1);
    expect(option?.uses).toBe(1);
    expect(option?.waives).toBe(ARTICLE_LIST[0]!.id);
    expect(option?.refusal).toBeNull();
  });

  it("dispatches the command without spending the soldier's turn", () => {
    const controller = orderController();
    const invoked = invokeGeneralOrderById(controller, WARRANT.id);

    expect(invoked.lastRejection).toBeNull();
    expect(invoked.lastCommands).toEqual([
      { kind: "generalOrder", unitId: ACTOR, guardSortieId: undefined, orderId: WARRANT.id },
    ]);
    expect(invoked.lastEvents.map((event) => event.kind)).toContain("generalOrderInvoked");
    // The posting is amended and the soldier still holds the turn with both
    // slots: the privilege was the company's, not the soldier's.
    expect(invoked.battle.rules.orders.articles).toEqual([]);
    const reselected = selectUnit(invoked, ACTOR);
    expect(reselected.turnBudget.canAct).toBe(true);
    expect(reselected.turnBudget.canMove).toBe(true);
  });

  it("refuses an exhausted privilege and one the company does not hold", () => {
    const spent = orderController({ posting: [ARTICLE_LIST[0]!, ARTICLE_LIST[1]!] });
    const once = invokeGeneralOrderById(spent, WARRANT.id);
    const after = selectUnit(once, ACTOR);
    expect(after.generalOrders[0]?.remaining).toBe(0);
    expect(after.generalOrders[0]?.refusal).toBe("exhausted");
    expect(invokeGeneralOrderById(after, WARRANT.id).lastRejection?.reason).toBe(
      "general-order-refused",
    );

    const bare = orderController({ privileges: [] });
    expect(invokeGeneralOrderById(bare, WARRANT.id).lastRejection?.reason).toBe("unknown-ability");
  });

  it("refuses it on lawless ground", () => {
    const controller = orderController({ lawless: true });
    expect(controller.generalOrders[0]?.refusal).toBe("lawless");
    expect(invokeGeneralOrderById(controller, WARRANT.id).lastRejection?.reason).toBe("lawless");
  });
});

/* --------------------------------------------------------------------------
 * T229 — the Orders band offers only the soldier's own orders
 * ------------------------------------------------------------------------ */

describe("actionOptionsFor — per-soldier loadouts (T229)", () => {
  it("hides catalogue actions the selected soldier was not trained to order", () => {
    const battle = createBattle(1815, {
      map: MAP,
      units: [
        makeUnit(ACTOR, coord(0, 0), { actionIds: [ADVANCE.id] }),
        makeUnit(FOE, FOE_AT, { side: "enemy", stats: { ...BASE_STATS, spd: 0 } }),
      ],
      abilities: [RIFLE, ADVANCE],
    });
    const controller = selectUnit(createBattleController(battle), ACTOR);
    expect(controller.actions.map((action) => action.id)).toEqual([ADVANCE.id]);
  });

  it("keeps the whole catalogue for a fixture without a loadout", () => {
    const controller = selected();
    expect(controller.actions.map((action) => action.id)).toEqual([RIFLE.id, ADVANCE.id]);
  });
});
