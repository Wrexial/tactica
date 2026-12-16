/**
 * Battle deployment from a contract (T118) — turn a company, a contract and a
 * battle map into a ready-to-play {@link BattleState}.
 *
 * The campaign loop (Phase 13) needed the last piece of the bridge between the
 * Officers' Mess and the Field: `src/data/` already described **who can fight**
 * (the enemy roster, T091), **where** (the battle maps' deployment zones,
 * T074/T092) and **why** (the contracts, T070), and `src/engine/battle.ts`
 * already knew how to build a battle from a `BattleSetup` (T022). What was
 * missing was the assembly step. This module is it.
 *
 * ```
 *   Company ── roster + PostAssignment (T051) ──► company units on `company` tiles
 *   ContractDef ─┐
 *                ├─► buildBattleFromContract ──► createBattle(seed, setup)
 *   BattleMapDef ┘        │
 *        │                └─ enemy order of battle (T118) ──► enemy units on `enemy` tiles
 *        └─ battleMapToTerrainMap + objective
 * ```
 *
 * ## What it does
 *
 * 1. **Validates the pairing.** Only a **combat** contract (`battle`,
 *    `skirmish` or `pacification`) fields a detachment; the contract must post
 *    the map it was handed, and the map must carry an authored **order of
 *    battle** (`src/data/enemies/ordersOfBattle.ts`). A detachment contract, a
 *    combat contract with no map, or a map with no garrison is an authoring
 *    fault that throws a {@link BattleDeploymentError} rather than fielding a
 *    half-empty board.
 * 2. **Deploys the company.** Up to one soldier per `company` tile, in roster
 *    order, each rebuilt with its **primary post's derived stats** (T018/T051)
 *    and full health/Élan, facing the enemy. Soldiers beyond the deploy limit
 *    wait in reserve.
 * 3. **Deploys the enemy.** Every unit of the map's order of battle is resolved
 *    through the authored roster (T091) onto its named `enemy` tile, facing the
 *    company, with its authored actions marked **mastered** (an irregular needs
 *    no Drill to use what it already knows).
 * 4. **Builds the action catalogue.** The union of the company's learned/
 *    skillset actions and the enemy's actions, translated from `AbilityDef` to
 *    the engine's `ActionSpec`. The engine then resolves them through the T117
 *    pipeline.
 * 5. **Passes the map's objective** to `createBattle`, so the action ends on
 *    its authored win/lose condition (T031).
 *
 * ## Contract (`agents.md` §2, §3, §7, §9)
 *
 * - **Deterministic.** The seed is a parameter; there is no `Math.random` and
 *   no clock. The same `(seed, company, contract, map)` yields a byte-identical
 *   battle, so a campaign action replays and a test is stable.
 * - **Pure.** Inputs are never mutated; the company and its roster are read,
 *   not written. Deployment is a value transformation.
 * - **Data-driven.** Which troop holds which tile, at what level, is authored
 *   content (the order of battle); no enemy id is special-cased here. Balance
 *   constants (the fallback movement rates) are named and documented.
 * - **Fail loudly at the boundary.** Malformed pairings throw a
 *   {@link BattleDeploymentError}; the engine's own `createBattle` then guards
 *   the assembled board.
 *
 * Reference: `docs/NAPOLEONIC_MAPPING.md` §0 (detachment scale), §10 (the
 * campaign loop) and §11 (irregular troops). Fiction, ids and balance are ours,
 * inspired by the FFTA mission/monster model rather than copied from it.
 */

import {
  actionAbilitiesForSkillset,
  BASIC_ATTACK_ABILITY_ID,
  findAbility,
} from "../data/abilities";
import { findEnemy, hasOrderOfBattle, orderOfBattleFor } from "../data/enemies";
import type { OrderOfBattleDef } from "../data/enemies/ordersOfBattle";
import {
  LOCATION_LIST,
  battleMapsForContract,
  getBattleMap,
  isBattleMapKey,
  type BattleMapDef,
  type LocationDef,
} from "../data/maps";
import { battleMapToTerrainMap } from "../data/maps/layout";
import type { AbilityDef, ContractDef, EnemyDef } from "../data/schema";
import type { AbilityEffect } from "../engine/actions/ability";
import type { ActionSpec } from "../engine/actions/resolve";
import { AUXILIARY_POST_ID, DEFAULT_IRREGULAR_POWER } from "../engine/barracks";
import { createBattle, type BattleState } from "../engine/battle";
import type { Company, RosterMember } from "../engine/company";
import { coord, type Coord, type Facing } from "../engine/grid";
import { asAbilityId, asConditionId, asUnitId, type AbilityId } from "../engine/ids";
import { deriveMemberStats } from "../engine/progression/posts";
import type { Seed } from "../engine/rng";
import { createUnit, type Unit } from "../engine/unit";
import {
  createArticlesField,
  createFieldOrders,
  createNoMansLand,
  hasProvost,
  type Battlefield,
} from "../engine/rules/noMansLand";
import { createProvost, PROVOST_POST_ID } from "../engine/provost";
import { guardSortieSpec, type GuardSortieSpec } from "../engine/actions/guardSortie";
import type { VolleySpec } from "../engine/actions/volley";
import { GUARD_SORTIES, isGuardSortieKey, type GuardSortieKey } from "../data/guards";
import { ORDER_CARD_LIST } from "../data/orderCards";
import { GENERAL_ORDER_LIST } from "../data/generalOrders";
import { ARTICLE_LIST } from "../data/articles";
import { asArticleId, asGeneralOrderId } from "../engine/ids";
import type { OrderCard } from "../engine/actions/orders";
import type { GeneralOrder } from "../engine/rules/generalOrders";
import type { BattleOrders } from "../engine/actions/orders";
import type { ArticleDef } from "../data/schema";
import type { BattleRules } from "../engine/battle";
import type { Commissions } from "../engine/rules/articles";
import { asGuardSortieId, asRegionId, type GuardSortieId, type UnitId } from "../engine/ids";
import { inBounds } from "../engine/grid";
import { isPassableAt } from "../engine/terrain";

/**
 * The soldier id the deployed Provost Marshal carries (T173). It is a stable
 * engine handle rather than an authored unit, so `findProvost` and a replay both
 * recognise the arbiter without a content lookup.
 */
export const DEPLOYED_PROVOST_ID: UnitId = asUnitId("provost");

/**
 * The great-power school the deployed marshal nominally belongs to. It is
 * fiction only — neutrality is a property of the **side**, not the power
 * (`src/engine/provost.ts`) — so the arbiter is hostile to no one whichever
 * school the field's convention names.
 */
export const DEPLOYED_PROVOST_POWER = "france" as const;

/**
 * Contract kinds that actually field a detachment. `detachment` contracts
 * (`src/data/contracts/detachments.ts`) dispatch soldiers away for a number of
 * campaign days and resolve without a board, so they are not deployable.
 */
export const COMBAT_CONTRACT_KINDS = ["battle", "skirmish", "pacification"] as const;
export type CombatContractKind = (typeof COMBAT_CONTRACT_KINDS)[number];

/* --------------------------------------------------------------------------
 * Errors
 * ------------------------------------------------------------------------ */

/**
 * Thrown when a battle cannot be assembled from the supplied contract and map:
 * a non-combat contract, a combat contract with no map, a map posted by a
 * different contract, or a map with no authored order of battle. These are
 * authoring/caller faults, not in-world illegal orders.
 */
export class BattleDeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BattleDeploymentError";
  }
}

/* --------------------------------------------------------------------------
 * Queries
 * ------------------------------------------------------------------------ */

/** `true` when `contract` fields a detachment on a battlefield. */
export function isCombatContract(contract: ContractDef): boolean {
  return (COMBAT_CONTRACT_KINDS as readonly string[]).includes(contract.kind);
}

/* --------------------------------------------------------------------------
 * Ability translation (data `AbilityDef` → engine `ActionSpec`)
 * ------------------------------------------------------------------------ */

/**
 * Translate an authored {@link AbilityDef} into the engine's {@link ActionSpec}.
 *
 * The numeric and targeting fields map straight across. The authoring schema
 * carries no damage *channel* (the FFTA split between Steel and Powder), so a
 * hostile action is delivered through the **Steel** channel — exactly the
 * fallback the executor already uses for a minimal spec (`executableSpec` in
 * `src/engine/actions/resolve.ts`). An ally- or self-target action with power
 * is translated as **Medicine**, and a zero-power action as the conditions it
 * applies or removes. A later content pass may author effects explicitly; this
 * bridge keeps a deployed battle immediately playable.
 */
export function actionSpecFromAbility(ability: AbilityDef): ActionSpec {
  const effects = effectsForAbility(ability);
  return {
    id: asAbilityId(ability.id),
    mpCost: ability.mpCost,
    chargeTime: ability.chargeTime,
    range: ability.range,
    power: ability.power,
    aoeShape: ability.aoeShape,
    aoeSize: ability.aoeSize,
    target: ability.target,
    hitRate: ability.hitRate,
    // T182 — the authored downhill reach flag travels into the battle spec.
    ...(ability.elevationBonus ? { elevationBonus: true } : {}),
    ...(effects === undefined ? {} : { effects }),
  };
}

/** The effect list an authored action implies; `undefined` when it is pure. */
function effectsForAbility(ability: AbilityDef): readonly AbilityEffect[] | undefined {
  const inflicts = ability.inflicts.map((id) => asConditionId(id));
  const cleanses = ability.cleanses.map((id) => asConditionId(id));

  if (ability.power === 0) {
    const effects: AbilityEffect[] = inflicts.map((conditionId) => ({
      kind: "condition",
      conditionId,
    }));
    for (const conditionId of cleanses) {
      effects.push({ kind: "cleanse", conditionId });
    }
    return effects.length === 0 ? undefined : effects;
  }

  if (ability.target === "ally" || ability.target === "self") {
    return [
      {
        kind: "heal",
        power: ability.power,
        ...(cleanses.length === 0 ? {} : { cleanses }),
      },
    ];
  }

  return [
    {
      kind: "steel",
      power: ability.power,
      ...(ability.element === undefined ? {} : { element: ability.element }),
      ...(inflicts.length === 0 ? {} : { inflicts }),
      ...(cleanses.length === 0 ? {} : { cleanses }),
    },
  ];
}

/* --------------------------------------------------------------------------
 * Geometry helpers
 * ------------------------------------------------------------------------ */

/** The tiles a map's deployment zone for `side` names, in authored order. */
function deploymentTiles(map: BattleMapDef, side: "company" | "enemy"): Coord[] {
  const zone = map.deployment.find((candidate) => candidate.side === side);
  return zone === undefined ? [] : zone.tiles.map((tile) => coord(tile.x, tile.y));
}

/** The centre of a set of tiles, rounded to the nearest whole tile. */
function centroidOf(tiles: readonly Coord[]): Coord {
  if (tiles.length === 0) return coord(0, 0);
  let x = 0;
  let y = 0;
  for (const tile of tiles) {
    x += tile.x;
    y += tile.y;
  }
  return coord(Math.round(x / tiles.length), Math.round(y / tiles.length));
}

/** The cardinal direction from `from` toward `to`, preferring the longer axis. */
function facingTowards(from: Coord, to: Coord): Facing {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return "north";
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "east" : "west";
  return dy >= 0 ? "south" : "north";
}

/* --------------------------------------------------------------------------
 * Company deployment
 * ------------------------------------------------------------------------ */

/** The roster members fielded and the units they became. */
interface CompanyDeployment {
  readonly members: readonly RosterMember[];
  readonly units: readonly Unit[];
}

/** Movement is not a growth stat; carry the soldier's stored rate into the derive. */
/**
 * Deploy the company onto its tiles. Up to one soldier per `company` tile takes
 * the field, in roster order; any surplus waits in reserve. Each unit is rebuilt
 * through `createUnit` (T017) with stats re-derived from its **primary post**
 * (T018/T051), full health and Élan, and no carried-in Honour or conditions.
 */
function deployCompany(company: Company, tiles: readonly Coord[], focus: Coord): CompanyDeployment {
  if (company.roster.length === 0) {
    throw new BattleDeploymentError(`company "${company.id}" has no soldiers on its roster`);
  }
  if (tiles.length === 0) {
    throw new BattleDeploymentError("the battle map has no company deployment tiles");
  }

  const fielded = company.roster.slice(0, tiles.length);
  const units = fielded.map((member, index) => {
    const at = tiles[index] as Coord;
    // T221 — the same derivation the camp shows: post growth, the soldier's
    // kit and their movement rates. Deployment used to drop the kit, so a
    // musket and uniform that read as +Steel/+HP in the barracks were discarded
    // the moment the soldier took the field.
    const stats = deriveMemberStats(member);
    return createUnit({
      ...member.unit,
      // T196 — the soldier takes the field in the post the camp shows them in.
      // The stored `postId` is a snapshot from when they were created, so a post
      // change in the barracks would otherwise deploy the old post's name and
      // Article facts alongside the new post's stats.
      postId: member.assignment.primaryPostId,
      side: "company",
      at,
      facing: facingTowards(at, focus),
      stats,
      hp: stats.hp,
      mp: stats.mp,
      judgePoints: 0,
      conditions: [],
      // T229 — the battle catalogue is everyone's union; the soldier may order
      // only their own chosen skillset's actions plus what they have learned.
      actionIds: memberActionIds(member),
    });
  });

  return { members: fielded, units };
}

/* --------------------------------------------------------------------------
 * Enemy deployment
 * ------------------------------------------------------------------------ */

/** The enemy units fielded and the definitions they came from. */
interface EnemyDeployment {
  readonly defs: readonly EnemyDef[];
  readonly units: readonly Unit[];
}

/**
 * Deploy an order of battle onto the map's `enemy` tiles. Every troop must
 * resolve to an authored irregular, stand on a tile of the map's enemy
 * deployment zone, and share a tile with no other troop; a violation throws a
 * {@link BattleDeploymentError} rather than silently dropping a defender.
 */
function deployEnemies(
  order: OrderOfBattleDef,
  enemyTiles: readonly Coord[],
  focus: Coord,
): EnemyDeployment {
  const seenTiles = new Set<string>();
  const defs: EnemyDef[] = [];
  const units: Unit[] = [];

  order.units.forEach((entry, index) => {
    const def = findEnemy(entry.enemyId);
    if (def === undefined) {
      throw new BattleDeploymentError(
        `order of battle for "${order.mapId}" names unknown troop "${entry.enemyId}"`,
      );
    }
    if (!enemyTiles.some((tile) => tile.x === entry.at.x && tile.y === entry.at.y)) {
      throw new BattleDeploymentError(
        `order of battle for "${order.mapId}" stations ${entry.enemyId} at { x: ${entry.at.x}, y: ${entry.at.y} }, which is not an enemy deployment tile`,
      );
    }
    const tileKey = `${entry.at.x},${entry.at.y}`;
    if (seenTiles.has(tileKey)) {
      throw new BattleDeploymentError(
        `order of battle for "${order.mapId}" stations two troops on { x: ${entry.at.x}, y: ${entry.at.y} }`,
      );
    }
    seenTiles.add(tileKey);

    const at = coord(entry.at.x, entry.at.y);
    units.push(
      createUnit({
        id: asUnitId(`enemy:${def.id}:${index}`),
        name: def.name,
        power: DEFAULT_IRREGULAR_POWER,
        postId: AUXILIARY_POST_ID,
        side: "enemy",
        level: entry.level ?? def.level,
        at,
        facing: facingTowards(at, focus),
        stats: def.stats,
        // An irregular needs no Drill to use what it already knows, so every
        // authored action is marked mastered (mirrors `deployIrregular`, T078).
        abilities: def.abilities.map((abilityId) => ({
          abilityId: asAbilityId(abilityId),
          drill: 0,
          mastered: true,
        })),
        actionIds: enemyActionIds(def),
      }),
    );
    defs.push(def);
  });

  if (units.length === 0) {
    throw new BattleDeploymentError(`order of battle for "${order.mapId}" fields no troops`);
  }

  return { defs, units };
}

/* --------------------------------------------------------------------------
 * Action catalogue
 * ------------------------------------------------------------------------ */

/** Deduplicate abilities by id, preserving first-seen order. */
function collectActions(abilities: readonly (AbilityDef | undefined)[]): readonly AbilityDef[] {
  const byId = new Map<string, AbilityDef>();
  for (const ability of abilities) {
    if (ability === undefined) continue;
    if (!byId.has(ability.id)) byId.set(ability.id, ability);
  }
  return [...byId.values()];
}

/**
 * Every **action** ability the fielded company can command: the action set of
 * each soldier's chosen skillset, plus any action-class ability it has learned
 * (T048/T051). Reaction, trait and volley abilities are not actions, so they
 * stay out of the battle's `act` catalogue and are read by the engine from the
 * units' mastered abilities instead.
 */
function companyActions(members: readonly RosterMember[]): readonly AbilityDef[] {
  const candidates: AbilityDef[] = [];
  for (const member of members) {
    for (const actionId of memberActionIds(member)) {
      const ability = findAbility(actionId);
      if (ability !== undefined) candidates.push(ability);
    }
  }
  return collectActions(candidates);
}

/**
 * The action abilities a company soldier may order (T229): their chosen action
 * skillset's actions, any action-class ability they have learned from Drill, and
 * the universal basic attack. Exported so the deployment and the camp read the
 * same list.
 */
export function memberActionIds(member: RosterMember): AbilityId[] {
  const ids: AbilityId[] = [];
  const seen = new Set<string>();
  const push = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(asAbilityId(id));
  };
  const skillsetId = member.assignment.actionSkillsetId;
  if (skillsetId !== null) {
    for (const ability of actionAbilitiesForSkillset(skillsetId)) push(ability.id);
  }
  for (const learned of member.unit.abilities) {
    const ability = findAbility(learned.abilityId);
    if (ability !== undefined && ability.abilityClass === "action") push(ability.id);
  }
  push(BASIC_ATTACK_ABILITY_ID);
  return ids;
}

/** The action abilities an irregular's authored kit grants on the field (T229). */
function enemyActionIds(def: EnemyDef): AbilityId[] {
  const ids: AbilityId[] = [];
  const seen = new Set<string>();
  const push = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(asAbilityId(id));
  };
  for (const abilityId of def.abilities) {
    const ability = findAbility(abilityId);
    if (ability !== undefined && ability.abilityClass === "action") push(abilityId);
  }
  push(BASIC_ATTACK_ABILITY_ID);
  return ids;
}

/** Every action-class ability the deployed irregulars bring to the field. */
function enemyActions(defs: readonly EnemyDef[]): readonly AbilityDef[] {
  const candidates: AbilityDef[] = [];
  for (const def of defs) {
    for (const abilityId of def.abilities) {
      const ability = findAbility(abilityId);
      if (ability !== undefined && ability.abilityClass === "action") {
        candidates.push(ability);
      }
    }
  }
  return collectActions(candidates);
}

/* --------------------------------------------------------------------------
 * Deployment
 * ------------------------------------------------------------------------ */

/**
 * The battlefield a contract is fought on (T164). A contract either **posts** a
 * map — the map names the contract in its own `contractId` — or **names** one
 * to reuse in `ContractDef.mapId`, so several missions can share a board the
 * way FFTA revisits its maps. Returns `null` when a combat contract has neither,
 * which the campaign treats as "no action to open".
 *
 * @throws BattleDeploymentError when `mapId` names no authored map.
 */
export function battleMapFor(contract: ContractDef): BattleMapDef | null {
  if (contract.mapId !== undefined) {
    if (!isBattleMapKey(contract.mapId)) {
      throw new BattleDeploymentError(
        `contract "${contract.id}" names unknown battle map "${contract.mapId}"`,
      );
    }
    return getBattleMap(contract.mapId);
  }
  return battleMapsForContract(contract.id)[0] ?? null;
}

/** Guard the contract/map pairing before any unit is built. */
function assertDeployable(contract: ContractDef, map: BattleMapDef): void {
  if (!isCombatContract(contract)) {
    throw new BattleDeploymentError(
      `contract "${contract.id}" is a ${contract.kind}; only ${COMBAT_CONTRACT_KINDS.join(", ")} contracts field a detachment`,
    );
  }
  if (contract.mapId !== undefined) {
    if (map.id !== contract.mapId) {
      throw new BattleDeploymentError(
        `contract "${contract.id}" names battle map "${contract.mapId}", not "${map.id}"`,
      );
    }
  } else {
    if (battleMapsForContract(contract.id).length === 0) {
      throw new BattleDeploymentError(`combat contract "${contract.id}" posts no battle map`);
    }
    if (map.contractId !== contract.id) {
      throw new BattleDeploymentError(
        `battle map "${map.id}" is not posted by contract "${contract.id}" (it names ${map.contractId ?? "no contract"})`,
      );
    }
  }
  if (!hasOrderOfBattle(map.id)) {
    throw new BattleDeploymentError(`battle map "${map.id}" has no authored order of battle`);
  }
}

/* --------------------------------------------------------------------------
 * The legal regime (T173)
 * ------------------------------------------------------------------------ */

/**
 * What the campaign layer tells `buildBattleFromContract` about the day and the
 * company. Everything here is authored/campaign data — the deployment helper
 * never decides a posting or a story gate itself.
 */
export interface BattleDeploymentOptions {
  /**
   * The day's Articles of War to post (`dailyArticlesFor(save).articles`).
   * Empty by default: a battle with no posting carried in is fought under no
   * standing order, exactly as it was before T173.
   */
  readonly articles?: readonly ArticleDef[];
  /**
   * The region's field regime. Omitted means it is derived from the map's
   * location: a No-Man's Land location fields no Provost (T065).
   */
  readonly field?: Battlefield;
  /** The Guard Sorties the story has unlocked (T062/T077). */
  readonly unlockedGuardSorties?: readonly GuardSortieId[];
  /** The company commander's soldier id, for the Red Card game-over rule. */
  readonly commanderId?: UnitId;
  /** The soldiers holding a Commission (hero medal, T059), immune to removal. */
  readonly commissions?: Commissions;
}

/**
 * The legal regime a battle at `map` is fought under, resolved from the
 * authored location rather than guessed by the caller. `locations.ts` flags a
 * No-Man's Land (the Highlands, mapping §9), so the regime is content.
 */
/** Location lookup by id, so resolving a regime costs nothing per deployment. */
const LOCATION_LOOKUP: ReadonlyMap<string, LocationDef> = new Map(
  LOCATION_LIST.map((location) => [location.id as string, location]),
);

export function battlefieldFor(map: BattleMapDef): Battlefield {
  const location = LOCATION_LOOKUP.get(map.locationId);
  const regionId = asRegionId(location?.regionId ?? map.locationId);
  return location?.isNoMansLand === true
    ? createNoMansLand(regionId)
    : createArticlesField(regionId);
}

/**
 * Assemble the {@link BattleRules} bundle a battle is created with: the field's
 * regime, the posting that regime actually permits, the story unlocks and the
 * commander.
 *
 * A No-Man's Land drops any supplied posting (`createFieldOrders`, T065), so a
 * lawless field can never carry an Article — the regime wins over the caller,
 * which is the whole point of the rule.
 */
export function battleRulesFor(
  map: BattleMapDef,
  options: BattleDeploymentOptions = {},
): BattleRules {
  const field = options.field ?? battlefieldFor(map);
  const orders: BattleOrders = createFieldOrders(field, options.articles ?? []);
  return {
    field,
    orders,
    unlockedGuardSorties: (options.unlockedGuardSorties ?? []).map((id) => asGuardSortieId(id)),
    ...(options.commanderId === undefined ? {} : { commanderId: options.commanderId }),
    commissions: (options.commissions ?? []).map((entry) => ({ unitId: entry.unitId })),
    reprimands: [],
  };
}

/**
 * The Provost Marshal's tile: the first free square **outside both deployment
 * zones**, scanned row by row, so the choice is deterministic and depends only
 * on the board.
 *
 * The arbiter deliberately keeps out of the deployment zones. A zone tile that
 * happens to be free today (the roster is smaller than the zone) is a slot
 * somebody will march into, and a marshal parked on the parade ground reads as
 * a member of the detachment rather than an observer. Returns `undefined` when
 * the board has no room for the marshal at all — a legitimate (if degenerate)
 * map, so a battle never fails over it.
 */
export function provostTileFor(map: BattleMapDef, units: readonly Unit[]): Coord | undefined {
  const occupied = new Set(units.map((unit) => `${unit.at.x},${unit.at.y}`));
  for (const zone of map.deployment) {
    for (const tile of zone.tiles) occupied.add(`${tile.x},${tile.y}`);
  }
  const terrain = battleMapToTerrainMap(map);
  for (let y = 0; y < terrain.grid.height; y++) {
    for (let x = 0; x < terrain.grid.width; x++) {
      const at = coord(x, y);
      if (!inBounds(terrain.grid, at)) continue;
      if (occupied.has(`${x},${y}`)) continue;
      if (!isPassableAt(terrain, at)) continue;
      return at;
    }
  }
  return undefined;
}

/**
 * Deploy the neutral arbiter when the ground has a Provost (T065/T066). A
 * lawless No-Man's Land fields none, and a board with no free tile fields none
 * — both are in-world facts rather than faults.
 */
export function deployProvost(map: BattleMapDef, units: readonly Unit[]): Unit | undefined {
  if (!hasProvost(battlefieldFor(map))) return undefined;
  if (units.some((unit) => unit.postId === PROVOST_POST_ID)) return undefined;
  const at = provostTileFor(map, units);
  if (at === undefined) return undefined;
  return createProvost({
    id: DEPLOYED_PROVOST_ID,
    power: DEPLOYED_PROVOST_POWER,
    at,
    facing: "south",
  });
}

/**
 * The soldier ids the company will actually field on `map`, in roster order and
 * capped by the deployment zone — the same slice {@link deployCompany} takes.
 *
 * Exposed because the campaign layer needs it to answer two questions the
 * deployment helper must not answer for itself: who commands this action, and
 * which of the fielded soldiers hold a Commission. It is a pure roster query —
 * no unit is built.
 */
export function fieldedCompanyIds(company: Company, map: BattleMapDef): readonly UnitId[] {
  const slots = deploymentTiles(map, "company").length;
  return company.roster.slice(0, slots).map((member) => member.unit.id);
}

/**
 * The company commander for an action (T058, mapping §3): the senior soldier
 * the deployment zone actually fields, or `undefined` when nobody takes the
 * field. The roster is authored in precedence order (the colour guard and staff
 * officers first), so "the first soldier posted" is the company's commander.
 */
export function commanderFor(
  company: Company,
  map: BattleMapDef,
  explicit?: UnitId,
): UnitId | undefined {
  const fielded = fieldedCompanyIds(company, map);
  if (explicit !== undefined) return fielded.includes(explicit) ? explicit : undefined;
  return fielded[0];
}

/**
 * Build the deterministic battle a combat contract is fought on.
 *
 * ```ts
 * const battle = buildBattleFromContract(seed, company, CONTRACTS["break-the-bridge"], BATTLE_MAPS["sainte-colombe-bridge"]);
 * ```
 *
 * The company fields up to one soldier per `company` tile (in roster order) with
 * its primary post's derived stats; the map's order of battle fields its
 * irregulars on the `enemy` tiles; the map's objective and both sides' actions
 * ride along. The return value is a normal {@link BattleState}, ready for
 * `step` and the battle controller.
 *
 * @throws BattleDeploymentError when the contract is not a combat contract, has
 *   no battle map, names a different map, or the map has no order of battle.
 * @throws RangeError when the order of battle names an unknown troop, an
 *   off-zone or duplicate tile, or fields no troops.
 */
export function buildBattleFromContract(
  seed: Seed,
  company: Company,
  contract: ContractDef,
  map: BattleMapDef,
  options: BattleDeploymentOptions = {},
): BattleState {
  assertDeployable(contract, map);

  const companyTiles = deploymentTiles(map, "company");
  const enemyTiles = deploymentTiles(map, "enemy");
  const companyFocus = centroidOf(enemyTiles);
  const enemyFocus = centroidOf(companyTiles);

  const companyDeployment = deployCompany(company, companyTiles, companyFocus);
  const enemyDeployment = deployEnemies(orderOfBattleFor(map.id), enemyTiles, enemyFocus);

  // T229 — the basic attack is always in the catalogue, whoever fields it.
  const basicAttack = findAbility(BASIC_ATTACK_ABILITY_ID);
  if (basicAttack === undefined) {
    throw new BattleDeploymentError(
      `the basic attack "${BASIC_ATTACK_ABILITY_ID}" is not authored`,
    );
  }
  const actions = collectActions([
    ...companyActions(companyDeployment.members),
    ...enemyActions(enemyDeployment.defs),
    basicAttack,
  ]).map(actionSpecFromAbility);

  // T177 — the company's C-Ability slot decides which Volleys the battle can
  // open, and the story's chapter decides which national formations answer a
  // Guard Sortie. Both come from authored data; nothing here is a hard-coded
  // list.
  const volleys = companyVolleys(companyDeployment.members);
  const orderCards = orderCardsFor();
  const guardSorties = unlockedGuardSortieSpecs(options.unlockedGuardSorties ?? []);

  // The arbiter stands on the field, not on either side (T066/T173), so it is
  // deployed after both detachments and takes the first free tile.
  const fielded: Unit[] = [...companyDeployment.units, ...enemyDeployment.units];
  const provost = deployProvost(map, fielded);

  return createBattle(seed, {
    map: battleMapToTerrainMap(map),
    units: provost === undefined ? fielded : [...fielded, provost],
    abilities: actions,
    volleys,
    guardSorties,
    orderCards,
    // T190 — the company's privileges. The authored privileges are the company's
    // standing staff work, held as the card hand is (D32).
    generalOrders: generalOrdersFor(),
    objective: map.objective,
    rules: battleRulesFor(map, options),
  });
}

/**
 * The company's **General Orders** privileges (T190), translated into the
 * engine's {@link GeneralOrder} unions. The authored list is the company's
 * standing staff work (D32), so every action carries the same privileges with
 * their full per-battle uses.
 */
export function generalOrdersFor(): readonly GeneralOrder[] {
  return GENERAL_ORDER_LIST.map((order) => ({
    id: asGeneralOrderId(order.id),
    name: order.name,
    description: order.description,
    flavour: order.flavour,
    uses: order.uses,
  }));
}

/**
 * The **order cards** the hand is dealt from (T184): the authored pool in
 * `src/data/orderCards.ts`, translated into the engine's {@link OrderCard}
 * unions.
 *
 * The whole pool is carried rather than a per-company selection: a company's
 * cards are its staff work, not its kit, and `canPlayOrderCard` already refuses
 * a card the posting cannot use (`already-active`, `not-active`, `at-capacity`,
 * `lawless`) — so the Field can grey out the dead ones without the engine
 * needing a "which cards does this company own" record.
 */
export function orderCardsFor(): readonly OrderCard[] {
  return ORDER_CARD_LIST.map((card): OrderCard =>
    card.kind === "standingOrder"
      ? { kind: "standingOrder", article: requireArticle(card.articleId) }
      : { kind: "counterOrder", articleId: asArticleId(card.articleId) },
  );
}

/** The authored Article a card names, or a loud failure. */
function requireArticle(id: string): ArticleDef {
  const article = ARTICLE_LIST.find((candidate) => candidate.id === id);
  if (article === undefined) {
    throw new BattleDeploymentError(`an order card names unknown Article "${id}"`);
  }
  return article;
}

/**
 * The **Volleys** the fielded company can open (T177): every `abilityClass:
 * "combo"` ability carried in a soldier's volley slot, translated to the
 * engine's {@link VolleySpec}.
 *
 * A Volley is FFTA's Combo (mapping §6) and lives in its own equipped slot
 * (`PostAssignment.slots.volley`, T051), so "which volleys are available" is
 * exactly "which soldiers brought one". The authored `abilityClass: "combo"`
 * abilities carry the chain range the executor needs; the retheme keeps the
 * mapping's adjacent default and lets content author a longer one.
 */
function companyVolleys(members: readonly RosterMember[]): readonly VolleySpec[] {
  const byId = new Map<string, VolleySpec>();
  for (const member of members) {
    const abilityId = member.assignment.slots.volley;
    if (abilityId === null) continue;
    const ability = findAbility(abilityId);
    if (ability === undefined || ability.abilityClass !== "combo") continue;
    if (!byId.has(ability.id)) byId.set(ability.id, volleySpecFromAbility(ability));
  }
  return [...byId.values()];
}

/**
 * Translate an authored combo ability into the engine's {@link VolleySpec}. The
 * fields are the action ones plus the FFTA chain range (`linkRange`), which the
 * reference lets each combo author between one and six tiles
 * (`docs/wiki/pages/Combo_(Tactics_Advance).md`); omitted means the mapping's
 * adjacent default (`DEFAULT_VOLLEY_LINK_RANGE`).
 */
export function volleySpecFromAbility(ability: AbilityDef): VolleySpec {
  const spec = actionSpecFromAbility(ability);
  return {
    ...spec,
    // A Volley is always aimed at the enemy; the authored `target` default of
    // "enemy" is made explicit because `VolleySpec` requires it.
    target: spec.target ?? "enemy",
    effects: spec.effects ?? [{ kind: "steel", power: spec.power }],
  };
}

/**
 * The executable **Guard Sortie** specs for the formations the story has
 * unlocked (T177). A formation the campaign has not met is not catalogued at
 * all, so the engine can only ever refuse a call it does not know — the
 * authored `GuardSortieDef` is the single source of the effect data
 * (`src/data/guards.ts`).
 */
function unlockedGuardSortieSpecs(unlocked: readonly GuardSortieId[]): readonly GuardSortieSpec[] {
  const specs: GuardSortieSpec[] = [];
  for (const id of unlocked) {
    if (!isGuardSortieKey(id)) continue;
    specs.push(guardSortieSpec(GUARD_SORTIES[id as GuardSortieKey]));
  }
  return specs;
}
