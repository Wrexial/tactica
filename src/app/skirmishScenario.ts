/**
 * Quick Battle (preset skirmish) — one self-contained, ready-made action.
 *
 * The campaign (`src/app/campaignController.ts`) needs an Officers' Mess, a
 * contract, a save and a calendar before it can field anybody. This module is
 * the opposite: a **single authored scene** — two preset teams, a named
 * objective and nothing else — so the game is playable the moment it opens and
 * so a designer can test the battle layer without touching the metagame.
 *
 * ```
 *   PRESET COMPANY (4) ──┐
 *                        ├─► createBattle(seed, setup) ──► BattleState
 *   PRESET ENEMY (4) ────┘        │
 *                                 └─ objective: annihilation (win/lose)
 * ```
 *
 * ## What it owns
 *
 * - Two **authored rosters** of four soldiers each: the free company's starting
 *   specialists against a scratch force of deserters, a veteran, a petard crew
 *   and a sapper party. Stats are authored directly (not grown from a level) so
 *   the two teams are actually balanced; the campaign's level curve is a
 *   separate concern.
 * - The **farmhouse** board (`src/data/maps/farmhouse-assault.json`) for its
 *   terrain and deployment zones, reused rather than re-authored.
 * - An **annihilation** objective (T031): win by putting every enemy out of
 *   action, lose if the company is wiped out.
 *
 * ## Contract (`agents.md` §2, §3, §7, §9)
 *
 * - **Pure and deterministic.** No `Math.random`, no clock; the seed is fixed
 *   and `createBattle` seeds the engine. The same call always yields the same
 *   battle.
 * - **Data-driven.** Terrain, deployment tiles and ability numbers come from
 *   `src/data`; this module only authors the matchup.
 * - **Engine untouched.** Everything here is a `BattleState` through the public
 *   factories — `createUnit`, `createBattle` and the AI runner.
 */

import { findAbility } from "../data/abilities";
import { GUARD_SORTIES } from "../data/guards";
import { BATTLE_MAPS } from "../data/maps";
import { battleMapToTerrainMap } from "../data/maps/layout";
import type { AbilityDef, PowerKey, StatBlock } from "../data/schema";
import type { ActionSpec } from "../engine/actions/resolve";
import { createBattle, findUnit, type BattleSetup, type BattleState } from "../engine/battle";
import type { BattleEvent } from "../engine/events";
import { coord, type Coord, type Facing } from "../engine/grid";
import { asAbilityId, asGuardSortieId, asPostId, asRegionId, asUnitId } from "../engine/ids";
import type { Seed } from "../engine/rng";
import { createUnit, type Unit, type UnitSide } from "../engine/unit";
import { DEFAULT_CONTROL_POLICY, autoBattleAllies, isAiControlled } from "./autoBattle";
import { AGGRESSIVE_FIELD_AI, runAiUntilPlayer } from "./battleRunner";
import {
  actionSpecFromAbility,
  generalOrdersFor,
  orderCardsFor,
  volleySpecFromAbility,
} from "./battleSetup";
import { guardSortieSpec } from "../engine/actions/guardSortie";
import { createBattleOrders } from "../engine/actions/orders";
import { ARTICLES } from "../data/articles";
import { createArticlesField } from "../engine/rules/noMansLand";

/* --------------------------------------------------------------------------
 * The scene
 * ------------------------------------------------------------------------ */

/** Fixed seed, so the same quick battle is fought every reload and in tests. */
export const SKIRMISH_SEED: Seed = "quick-battle-farmhouse";

/** The reused board: a stone farmhouse with four deployment tiles a side. */
export const SKIRMISH_MAP_ID = "farmhouse-assault";

/** The action's display name, for the Field panel. */
export const SKIRMISH_NAME = "The Farmhouse";

/** One authored fighter: identity, post, stats and the actions it can use. */
interface PresetFighter {
  readonly id: string;
  readonly name: string;
  readonly power: PowerKey;
  readonly postId: string;
  readonly stats: StatBlock;
  /** Authored action ability ids (keys of `src/data/abilities`). */
  readonly abilities: readonly string[];
}

/**
 * The company's four starting specialists. Deliberately an **assortment**: a
 * line fusilier, a grenadier, a marksman and a surgeon, so the quick battle
 * exercises ranged fire, melee, area damage and healing in one fight.
 */
const COMPANY_ROSTER: readonly PresetFighter[] = [
  {
    // T153 — the Speeds are deliberately close (35/32/34/33). The first
    // authored spread (36/30/40/32) let the marksman outrun the line, and the
    // field AI committed him alone, so the defenders focus-fired him down: the
    // T152 baseline had the company losing all eight seeds. Tightening only the
    // Speeds turns the same seeds into a genuine contest; raising HP changed
    // nothing and raising attack made it 8–0, so cohesion is the lever.
    id: "skirmish-aubry",
    name: "Sgt. Aubry",
    power: "france",
    postId: "fusilier",
    stats: { hp: 62, mp: 24, atk: 13, def: 9, mag: 4, res: 6, spd: 35, move: 4, jump: 2 },
    // T178 — the company's C-Ability: a Volley, catalogued apart from the
    // actions so the Honour order is reachable in the preset scene.
    abilities: ["bayonet-charge", "volley-fire", "close-order-drill", "massed-volley"],
  },
  {
    id: "skirmish-bouvet",
    name: "Cpl. Bouvet",
    power: "france",
    postId: "grenadier",
    stats: { hp: 70, mp: 18, atk: 15, def: 10, mag: 3, res: 5, spd: 32, move: 4, jump: 2 },
    abilities: ["crushing-blow", "bayonet-charge", "grenade-lob", "storm-the-breach"],
  },
  {
    id: "skirmish-okafor",
    name: "Pte. Okafor",
    power: "britain",
    postId: "marksman",
    stats: { hp: 54, mp: 22, atk: 12, def: 7, mag: 4, res: 6, spd: 34, move: 5, jump: 3 },
    abilities: ["aimed-shot", "leading-shot", "mark-the-range"],
  },
  {
    id: "skirmish-marchand",
    name: "Dr. Marchand",
    power: "france",
    postId: "surgeon",
    stats: { hp: 50, mp: 30, atk: 9, def: 6, mag: 8, res: 8, spd: 33, move: 4, jump: 2 },
    abilities: [
      "surgical-dressing",
      "restore-the-wounded",
      "revive-casualty",
      "cleanse-ailment",
      "bayonet-charge",
      "snap-shot",
    ],
  },
];

/** The opposing scratch force: four irregulars holding the farmhouse. */
const ENEMY_ROSTER: readonly PresetFighter[] = [
  {
    id: "skirmish-line-deserter",
    name: "Line Deserter",
    power: "france",
    postId: "fusilier",
    stats: { hp: 58, mp: 16, atk: 12, def: 8, mag: 3, res: 4, spd: 30, move: 4, jump: 2 },
    abilities: ["bayonet-charge", "volley-fire", "massed-volley"],
  },
  {
    id: "skirmish-veteran",
    name: "Veteran Serjeant",
    power: "france",
    postId: "grenadier",
    stats: { hp: 68, mp: 16, atk: 14, def: 9, mag: 3, res: 5, spd: 27, move: 4, jump: 2 },
    abilities: ["crushing-blow", "bayonet-charge"],
  },
  {
    id: "skirmish-petard",
    name: "Petard Crew",
    power: "france",
    postId: "artilleryman",
    stats: { hp: 52, mp: 20, atk: 11, def: 7, mag: 5, res: 5, spd: 33, move: 4, jump: 2 },
    abilities: ["grenade-lob", "bayonet-charge"],
  },
  {
    id: "skirmish-sapper",
    name: "Sapper Party",
    power: "russia",
    postId: "sapper",
    stats: { hp: 56, mp: 18, atk: 12, def: 8, mag: 4, res: 5, spd: 31, move: 4, jump: 2 },
    abilities: ["bayonet-charge", "aimed-shot"],
  },
];

/* --------------------------------------------------------------------------
 * Construction
 * ------------------------------------------------------------------------ */

/** The region the quick battle is fought in (flavour only; ordinary ground). */
const SKIRMISH_REGION_ID = "sainte-colombe";

/** Resolve an authored ability or fail loudly at scene construction. */
function requireAbility(id: string): AbilityDef {
  const ability = findAbility(id);
  if (ability === undefined) {
    throw new RangeError(`quick battle names unknown ability "${id}"`);
  }
  return ability;
}

/**
 * Honour a quick-battle soldier opens with. A campaign soldier earns Honour
 * from play (T175); the preset action has no earlier turns to earn it in, so the
 * quick battle hands every soldier **one** point — enough to open a single Volley
 * at the minimum commitment (×1.6 power, D23) and far short of the ten a Guard
 * Sortie costs, which is exactly the contrast the scene is there to show.
 *
 * Three points was the first attempt and it broke the T152 contest: the field AI
 * now commits its whole pool (T181), and `(10 + 4×3 + 2)/10` made the opening
 * Volley a one-shot kill, so whichever line fired first won every seed 8–0. Two
 * against one leaves the volley a real decision rather than a decider: the
 * measured splits are 5–3 and 4–4, recorded in `docs/BALANCE.md`.
 */
export const SKIRMISH_STARTING_HONOUR = 2;

/** The scratch force's opening Honour (T181); see {@link SKIRMISH_STARTING_HONOUR}. */
export const SKIRMISH_ENEMY_HONOUR = 1;

/** Build one soldier through the authored engine factory. */
function buildFighter(fighter: PresetFighter, at: Coord, side: UnitSide, facing: Facing): Unit {
  return createUnit({
    id: asUnitId(fighter.id),
    name: fighter.name,
    power: fighter.power,
    postId: asPostId(fighter.postId),
    side,
    level: 1,
    at,
    facing,
    stats: fighter.stats,
    hp: fighter.stats.hp,
    mp: fighter.stats.mp,
    // T181 — **both** sides open with Honour, the company with one more. The
    // field AI now opens Volleys, so a scene that armed only the company handed
    // it a free kill per turn (8–0 in the T152 sweep); the preset matchup is
    // meant to stay a contest, and a modest edge is the protagonist's.
    judgePoints: side === "company" ? SKIRMISH_STARTING_HONOUR : SKIRMISH_ENEMY_HONOUR,
    abilities: fighter.abilities.map((abilityId) => ({
      abilityId: asAbilityId(abilityId),
      drill: 0,
      mastered: true,
    })),
    // T229 — the preset fighter orders only the actions it was authored with.
    actionIds: fighter.abilities.map((abilityId) => asAbilityId(abilityId)),
  });
}

/** The deployment tiles a side may use on the quick-battle board. */
function tilesFor(side: "company" | "enemy"): Coord[] {
  const zone = BATTLE_MAPS[SKIRMISH_MAP_ID].deployment.find((entry) => entry.side === side);
  return zone === undefined ? [] : zone.tiles.map((tile) => coord(tile.x, tile.y));
}

/**
 * The preset two-team `BattleSetup`: the authored rosters deployed on the
 * farmhouse board with their action catalogue and an annihilation objective.
 * Four company specialists face four enemy irregulars. The company's Speeds are
 * grouped tightly (35/32/34/33) so the line arrives together rather than
 * feeding in one soldier at a time — the T153 fix for the T152 baseline — and
 * Sgt. Aubry (Speed 35) opens the action.
 *
 * Exposed separately from {@link createSkirmishBattle} so a headless harness
 * (the T152 balance baseline) can replay the same authored matchup from a
 * different seed without duplicating the rosters.
 */
export function skirmishSetup(): BattleSetup {
  const map = BATTLE_MAPS[SKIRMISH_MAP_ID];
  const companyTiles = tilesFor("company");
  const enemyTiles = tilesFor("enemy");
  if (companyTiles.length < COMPANY_ROSTER.length || enemyTiles.length < ENEMY_ROSTER.length) {
    throw new RangeError(`quick-battle board "${SKIRMISH_MAP_ID}" has too few deployment tiles`);
  }

  const units: Unit[] = [
    ...COMPANY_ROSTER.map((fighter, index) =>
      buildFighter(fighter, companyTiles[index] as Coord, "company", "east"),
    ),
    ...ENEMY_ROSTER.map((fighter, index) =>
      buildFighter(fighter, enemyTiles[index] as Coord, "enemy", "west"),
    ),
  ];

  const seen = new Map<string, AbilityDef>();
  for (const fighter of [...COMPANY_ROSTER, ...ENEMY_ROSTER]) {
    for (const id of fighter.abilities) {
      if (!seen.has(id)) seen.set(id, requireAbility(id));
    }
  }
  // T178 — a Combo ability is a **Volley**, not an action (mapping §6), so it is
  // catalogued apart: the action list keeps the A-Abilities and the volley
  // catalogue gets the C-Abilities the rosters brought.
  const authored = [...seen.values()];
  const actions: ActionSpec[] = authored
    .filter((ability) => ability.abilityClass === "action")
    .map(actionSpecFromAbility);
  const volleys = authored
    .filter((ability) => ability.abilityClass === "combo")
    .map(volleySpecFromAbility);

  return {
    map: battleMapToTerrainMap(map),
    units,
    abilities: actions,
    volleys,
    // The story has not been fought in a sandbox action, so exactly one
    // formation answers the call: the Old Guard, the first the campaign
    // unlocks (`src/data/guards.ts`). It still needs the full ten Honour.
    guardSorties: [guardSortieSpec(GUARD_SORTIES["old-guard"])],
    // T188 — the preset scene carries the authored hand, so the order cards are
    // reachable in play (and in the e2e) exactly as they are in a campaign action.
    orderCards: orderCardsFor(),
    generalOrders: generalOrdersFor(),
    rules: {
      field: createArticlesField(asRegionId(SKIRMISH_REGION_ID)),
      // T191 — the preset scene is fought under a posting, so the company's
      // privileges and counter-orders have something to act on. `no-rifle` is
      // the one the hand can strike, and it leaves `no-fire` free for the
      // Standing Order card to post.
      orders: createBattleOrders([ARTICLES["no-rifle"]]),
      unlockedGuardSorties: [asGuardSortieId("old-guard")],
    },
    objective: { kind: "annihilation" },
  };
}

/** Build the preset two-team battle from {@link skirmishSetup}. */
export function createSkirmishBattle(): BattleState {
  return createBattle(SKIRMISH_SEED, skirmishSetup());
}

/* --------------------------------------------------------------------------
 * Driving the enemy (the shared Field-AI path — T143)
 * ------------------------------------------------------------------------ */

/** The result of one Field-AI phase, for any battle scenario. */
export interface FieldAiUpdate {
  readonly battle: BattleState;
  /** Events emitted by the AI turns, in resolution order (for the renderer). */
  readonly events: readonly BattleEvent[];
}

/** Backwards-compatible alias for the quick battle's own update shape. */
export type SkirmishUpdate = FieldAiUpdate;

/**
 * Whether any AI-controlled soldier holds the turn. This is the shared gate
 * for the sandbox demo, Quick Battle and campaign Field modes (T143), so no
 * mode can silently skip its hostile phase.
 */
export function fieldAiHoldsTurn(battle: BattleState): boolean {
  if (battle.phase === "finished") return false;
  const actorId = battle.currentActorId;
  if (actorId === null) return false;
  const actor = findUnit(battle, actorId);
  return actor !== undefined && isAiControlled(actor, DEFAULT_CONTROL_POLICY);
}

/**
 * If an AI soldier holds the turn, take **every** consecutive hostile turn and
 * hand control back to the player. Returns `null` when nothing happened: the
 * battle is over, no AI soldier holds the turn, or a company soldier is waiting
 * to act. Pure and deterministic — the AI plans through the seeded utility AI
 * (T095) and every command goes through `step`.
 */
export function advanceFieldBattle(battle: BattleState): FieldAiUpdate | null {
  if (!fieldAiHoldsTurn(battle)) return null;

  const run = runAiUntilPlayer(battle, {
    policy: DEFAULT_CONTROL_POLICY,
    ai: AGGRESSIVE_FIELD_AI,
  });
  if (run.state === battle) return null;
  return { battle: run.state, events: run.events };
}

/**
 * Take exactly **one** AI soldier's turn, so the caller can pace a whole enemy
 * phase one action at a time (animation, pause, next). Returns `null` when no AI
 * soldier holds the turn or nothing changed.
 */
export function runFieldAiTurn(battle: BattleState): FieldAiUpdate | null {
  if (!fieldAiHoldsTurn(battle)) return null;
  const run = runAiUntilPlayer(battle, {
    policy: DEFAULT_CONTROL_POLICY,
    ai: AGGRESSIVE_FIELD_AI,
    maxTurns: 1,
  });
  if (run.state === battle) return null;
  return { battle: run.state, events: run.events };
}

/** Whether the quick battle is waiting on an AI-controlled soldier. */
export function skirmishAiHoldsTurn(battle: BattleState): boolean {
  return fieldAiHoldsTurn(battle);
}

/** Take every consecutive hostile quick-battle turn (the shared Field phase). */
export function advanceSkirmishBattle(battle: BattleState): SkirmishUpdate | null {
  return advanceFieldBattle(battle);
}

/** Take exactly one hostile quick-battle turn (the shared Field step). */
export function runSkirmishTurn(battle: BattleState): SkirmishUpdate | null {
  return runFieldAiTurn(battle);
}

/**
 * Auto-battle the rest of any Field action: hand both sides to the deterministic
 * AI (with {@link AGGRESSIVE_FIELD_AI}) and play until the objective resolves.
 * Shared by Quick Battle, the opening sandbox and the campaign's "commit the
 * company" order (T098/T119/T146); pure and deterministic like any other AI
 * turn.
 */
export function resolveFieldBattle(battle: BattleState): SkirmishUpdate {
  const policy = autoBattleAllies(DEFAULT_CONTROL_POLICY, "all");
  let working = battle;
  const events: BattleEvent[] = [];
  for (let i = 0; i < 200 && working.phase !== "finished"; i++) {
    const run = runAiUntilPlayer(working, { policy, ai: AGGRESSIVE_FIELD_AI, maxTurns: 24 });
    events.push(...run.events);
    if (run.state === working) break; // stalled — bail rather than spin
    working = run.state;
  }
  return { battle: working, events };
}

/** Quick Battle's name for {@link resolveFieldBattle}. */
export function resolveSkirmishBattle(battle: BattleState): SkirmishUpdate {
  return resolveFieldBattle(battle);
}
