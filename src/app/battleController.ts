/**
 * Battle UI state machine (T027) — the controller that turns player intent into
 * engine commands and exposes everything the HUD, move overlay and action menu
 * need to render (`agents.md` §7).
 *
 * The engine (`src/engine/battle.ts`) stays the single source of truth: this
 * module never forks the simulation or invents rules. It holds a
 * {@link BattleState}, presents a small, serialisable **UI phase**
 * ({@link BattleUiPhase}) plus the tiles/options relevant to that phase, and —
 * when the player confirms an order — commits it through the engine's
 * `step(state, command)` entry point. Every intent is a pure function returning
 * a **new** {@link BattleController}; nothing mutates its input, so the React
 * overlay can diff state cheaply and tests can replay an intent sequence.
 *
 * ## The supported flow
 *
 * The task's acceptance describes the FFTA turn: **select unit → show move
 * range → move → choose action → target → confirm**. Those map onto the phases:
 *
 * ```
 *   select ──selectUnit──▶ command ──planMove──▶ move
 *                            │                     │
 *                            │                     └── confirmOrder ──▶ command (march committed)
 *                            │
 *                            └── chooseAction ──▶ target ──chooseTarget──▶ confirm
 *                                                                             │
 *                                                                         confirmOrder
 *                                                                             ▼
 *                                                                           select
 * ```
 *
 * A unit's Orders Tempo turn is the FFTA **move + act** pair, and the engine
 * now models it natively (T115): a `move` command leaves the actor's turn open,
 * so the player commits the march on its own (T138), stays in `command` for the
 * same soldier, then chooses an action from the committed tile (T139). The
 * action path is **state-only**: targeting always derives its reach from the
 * soldier's committed `unit.at`, never from a retained preview path, so a turn
 * dispatches `["move"]` and then `["act"]`, never `[move, act]` in one batch.
 * (The engine still understands a folded `ActCommand.move` for AI/replays —
 * `src/engine/commands.ts`, T124 — the human controller just never builds one.)
 * A passing turn is an explicit `wait` (the End Turn control), never a
 * synthetic move closer.
 * The engine owns the turn bookkeeping (declare → charge → resolve → end-turn →
 * advance tempo) and every intent is a replayable command in the log. The
 * engine's per-turn budget (`hasMovedThisTurn` / `hasActedThisTurn`, T127) is
 * the single source of truth for both layers (T141): {@link turnBudgetFor}
 * derives the overlay's `canMove` / `canAct` from the very flags
 * `validateCommand` enforces, so a partially-spent turn handed in from a
 * mid-turn save offers exactly the orders the engine would accept — no march
 * after a march, no action after an action.
 *
 * ## What the UI gets
 *
 * {@link BattleController} is the one value the overlay reads:
 *
 * - {@link BattleController.phase} — which screen to show;
 * - {@link BattleController.selectedUnitId} / `canAct` — whose turn it is and
 *   which half of the budget is still open;
 * - {@link BattleController.turnBudget} — the move/act slots in one value;
 * - {@link BattleController.moveRange} — the blue reachable tiles (T030);
 * - {@link BattleController.pendingPath} — the planned march to preview;
 * - {@link BattleController.actions} — the available action menu, with cost;
 * - {@link BattleController.targetTiles} — the tiles an aimed action can hit;
 * - {@link BattleController.lastCommands} / `lastEvents` / `lastRejection` —
 *   what the last committed order did, for animation and logs.
 *
 * Contract (`agents.md` §2, §7, §9): the controller lives in `src/app`, so it
 * may drive the engine, but it stays framework-free (no DOM, no React) and
 * deterministic (no `Math.random`, no clock). Names follow the retheme: a
 * **soldier** takes an Orders Tempo turn, spends **Élan**, and the UI never
 * leaks the underlying FFTA vocabulary.
 *
 * Reference: `docs/wiki/pages/Move_(stat).md` (the blue move range),
 * `docs/wiki/pages/Charge_time.md` (whose turn it is).
 */

import { actionSpecOf, type ActionSpec } from "../engine/actions/resolve";
import type { GuardSortieSpec } from "../engine/actions/guardSortie";
import type { VolleySpec } from "../engine/actions/volley";
import {
  beginBattle,
  findUnit,
  step,
  type BattleRejection,
  type BattleRejectionReason,
  type BattleState,
} from "../engine/battle";
import type { Command, Target } from "../engine/commands";
import type { BattleEvent } from "../engine/events";
import { inBounds, type Coord, type Facing } from "../engine/grid";
import {
  asArticleId,
  type AbilityId,
  type ArticleId,
  type GeneralOrderId,
  type GuardSortieId,
  type UnitId,
} from "../engine/ids";
import { canInvokeGeneralOrder, type GeneralOrderFailReason } from "../engine/rules/generalOrders";
import { findPath, reachableWithin, type ReachableTile } from "../engine/pathfinding";
import { tilesInRange } from "../engine/targeting";
import { isOutOfAction, type Unit } from "../engine/unit";
import { GUARD_SORTIE_COST } from "../engine/rules/honour";
import { canPlayOrderCard, type OrderCard, type OrderFailReason } from "../engine/actions/orders";
import { ORDER_CARD_LIST } from "../data/orderCards";
import { GUARD_SORTIES, isGuardSortieKey, type GuardSortieKey } from "../data/guards";

/* --------------------------------------------------------------------------
 * UI phases
 * ------------------------------------------------------------------------ */

/**
 * The screens the battle overlay can be showing. The machine advances through
 * these as the player selects, aims and confirms; `finished` is terminal.
 *
 * - `select` — nobody selected; waiting for the player to pick a soldier.
 * - `command` — a soldier is selected; move range and the action menu are shown.
 * - `move` — a destination is planned; the path is previewed, awaiting confirm.
 * - `target` — an action is chosen; the player is picking who/what to hit.
 * - `confirm` — the turn plan is complete; awaiting the final confirm.
 * - `finished` — the battle is over (T031 will populate `battle.outcome`).
 */
export const BATTLE_UI_PHASES = [
  "select",
  "command",
  "move",
  "target",
  "confirm",
  "finished",
] as const;
export type BattleUiPhase = (typeof BATTLE_UI_PHASES)[number];

/** One entry in the action menu, carrying its engine spec and affordability. */
export interface ActionOption {
  /** The action's id, as stored in the battle's catalogue. */
  readonly id: AbilityId;
  /** The resolved numbers the engine will use (`mpCost`, `chargeTime`, ...). */
  readonly spec: ActionSpec;
  /** Whether the selected soldier can currently pay its Élan cost. */
  readonly affordable: boolean;
}

/**
 * One **Volley** the selected soldier could open (T177/T178): FFTA's Combo,
 * rethemed as the company's massed fire (mapping §6).
 *
 * A Volley is not an action: it lives in the soldier's own C-Ability slot, is
 * catalogued apart from the action list, and commits **Honour** rather than
 * Élan. The option therefore carries the Honour the soldier actually holds, so
 * the menu can show the commitment and grey out a soldier with none.
 */
export interface VolleyOption {
  /** The volley's ability id, as stored in the battle's volley catalogue. */
  readonly id: AbilityId;
  /** The resolved numbers the engine will use. */
  readonly spec: VolleySpec;
  /** Whether the soldier holds at least the one Honour a Volley needs. */
  readonly affordable: boolean;
  /** The largest commitment the soldier can currently pay (`0` when short). */
  readonly honourCap: number;
}

/**
 * One **Guard Sortie** the battle can call (T177/T178): FFTA's Totema, the
 * national elite formation (mapping §4). The story gate is the battle's own
 * unlocked list, so an unmet formation is still listed but not callable — the
 * player can see what the campaign will eventually give them.
 */
export interface GuardSortieOption {
  /** The formation's id, as stored in the battle's catalogue. */
  readonly id: GuardSortieId;
  /** The resolved spec the executor runs. */
  readonly spec: GuardSortieSpec;
  /** Whether the field's Honour pool can pay the fixed ten. */
  readonly affordable: boolean;
  /** The Honour the soldier holds, so the menu can show the shortfall. */
  readonly honourHave: number;
  /** Player-facing name of the formation (mapping §14 — the fiction). */
  readonly name: string;
  /** Whether the story has unlocked this formation (T062/T077). */
  readonly unlocked: boolean;
}

/**
 * One **order card** in the company's hand (T184/T188), with the reason it can
 * or cannot be played right now.
 *
 * The card is staff work, not kit (D32): the hand is the whole authored pool, so
 * the menu's job is to tell the player which cards the posting can actually
 * take. `refusal` is the engine's own `canPlayOrderCard` verdict, so the button
 * state and the command validation can never disagree.
 */
export interface OrderCardOption {
  /** Index into the battle's hand — the card's identity within this action. */
  readonly index: number;
  /** The card itself (a Standing Order carries its Article by value). */
  readonly card: OrderCard;
  /** Player-facing name from the authored pool (`src/data/orderCards.ts`). */
  readonly name: string;
  /** One-line rules text, for the tooltip. */
  readonly description: string;
  /** Why the card cannot be played, or `null` when it can. */
  readonly refusal: OrderFailReason | null;
}

/**
 * One **General Order** privilege the company holds (T064/T191), with its
 * remaining waivers and the reason it cannot be used right now.
 *
 * The option carries the Article the invocation *would* waive — the engine takes
 * the first one in force, in posting order — so the player can see the
 * consequence before committing rather than discovering it afterwards.
 */
export interface GeneralOrderOption {
  /** The privilege's id, as the battle board keys it. */
  readonly id: GeneralOrderId;
  /** Player-facing name and rules text (authored, `src/data/generalOrders.ts`). */
  readonly name: string;
  readonly description: string;
  /** Waivers left this battle. */
  readonly remaining: number;
  /** Total waivers the privilege allows, for "1 of 1" style display. */
  readonly uses: number;
  /** The Article that would be waived, when one is in force. */
  readonly waives: ArticleId | null;
  /** Why the privilege cannot be invoked, or `null` when it can. */
  readonly refusal: GeneralOrderFailReason | null;
}

/** Which family of order is currently staged, if any (T178). */
export type PendingOrderKind = "act" | "volley" | "guardSortie" | "orderCard" | "generalOrder";

/**
 * One soldier's remaining per-turn budget (T141).
 *
 * `hasMoved` / `hasActed` are the engine's recorded slots and `canMove` /
 * `canAct` fold in turn ownership and fitness. A soldier that does not own the
 * turn reports an untouched budget, so a read-only selection never looks like a
 * half-spent turn.
 */
export interface TurnBudget {
  readonly hasMoved: boolean;
  readonly hasActed: boolean;
  readonly canMove: boolean;
  readonly canAct: boolean;
}

/**
 * The complete controller value. Treat it as immutable: every intent returns a
 * new controller. The overlay may hold this directly in a store (Zustand) and
 * read fields without further derivation.
 */
export interface BattleController {
  /** The engine state. The controller owns the latest value and never mutates it. */
  readonly battle: BattleState;
  /** Which UI screen is showing. */
  readonly phase: BattleUiPhase;
  /** The soldier the player picked, or `null` before a selection. */
  readonly selectedUnitId: UnitId | null;
  /**
   * Whether the selected soldier currently holds the Orders Tempo turn, is fit
   * to act, **and** still has its act slot. Mirrors
   * {@link TurnBudget.canAct}; a soldier can be selected for *inspection* when
   * this is false, but no actions are offered.
   */
  readonly canAct: boolean;
  /**
   * Whether the selected soldier still has its move slot: it holds the turn, is
   * fit, and has not marched yet. Mirrors {@link TurnBudget.canMove}.
   */
  readonly canMove: boolean;
  /**
   * The selected soldier's remaining turn budget, read straight from the
   * engine's flags (T141). The overlay derives both the move range and the
   * action menu from this value, so it can never offer an order the engine
   * would refuse.
   */
  readonly turnBudget: TurnBudget;
  /** Every tile the selected soldier can reach, cheapest cost included (T030). */
  readonly moveRange: readonly ReachableTile[];
  /** The action menu for the selected soldier, in catalogue order. */
  readonly actions: readonly ActionOption[];
  /** The Volleys the selected soldier could open (T178), in catalogue order. */
  readonly volleys: readonly VolleyOption[];
  /** The Guard Sorties the battle can call (T178), in catalogue order. */
  readonly guardSorties: readonly GuardSortieOption[];
  /** The order cards in the company's hand, with their playability (T188). */
  readonly orderCards: readonly OrderCardOption[];
  /** The company's General Orders privileges and their remaining uses (T191). */
  readonly generalOrders: readonly GeneralOrderOption[];
  /** The planned march (origin first), when a destination has been chosen. */
  readonly pendingPath: readonly Coord[] | null;
  /**
   * The chosen action/volley id, when one is being aimed (T178). Kept under the
   * one name so the targeting overlay has a single aim to preview; read
   * {@link pendingKind} to know which family it belongs to.
   */
  readonly pendingActionId: AbilityId | null;
  /** Which family of order is staged, or `null` before one is chosen (T178). */
  readonly pendingKind: PendingOrderKind | null;
  /** The Honour committed to a staged Volley (T178); `0` for every other order. */
  readonly pendingHonour: number;
  /** The formation staged for a Guard Sortie (T178), if one is being confirmed. */
  readonly pendingGuardSortieId: GuardSortieId | null;
  /** The card staged for an order-card play (T188), if one is being confirmed. */
  readonly pendingOrderCard: OrderCard | null;
  /** The privilege staged for a General Order (T191), if one is pending. */
  readonly pendingGeneralOrderId: GeneralOrderId | null;
  /** The chosen target, when one has been picked. */
  readonly pendingTarget: Target | null;
  /** Tiles the aimed action can reach; empty outside the `target` phase. */
  readonly targetTiles: readonly Coord[];
  /** The cursor/hover tile, for keyboard and pointer focus. */
  readonly cursor: Coord | null;
  /** The commands the last confirmed order issued, in order (for logs/replays). */
  readonly lastCommands: readonly Command[];
  /** Events the last confirmed order produced, in resolution order. */
  readonly lastEvents: readonly BattleEvent[];
  /** Why the last confirmed order or intent was refused, or `null`. */
  readonly lastRejection: BattleRejection | null;
}

/* --------------------------------------------------------------------------
 * Queries shared with the input/render layers
 * ------------------------------------------------------------------------ */

/**
 * Every tile another **in-action** soldier currently occupies; the mover's own
 * is ignored. Out-of-action soldiers do not block ground (T146), matching the
 * engine's move validator so the overlay and the rules agree.
 */
function occupiedByOthers(state: BattleState, mover: Unit): Coord[] {
  return state.units
    .filter((unit) => unit.id !== mover.id && !isOutOfAction(unit))
    .map((unit) => ({ x: unit.at.x, y: unit.at.y }));
}

/**
 * The blue movement range (FFTA `Move`, `docs/wiki/pages/Move_(stat).md`): every
 * tile `unit` can reach within its Move budget, respecting terrain, Climb and
 * occupied tiles. Exported so the move overlay (T030) and AI (T095) share one
 * definition.
 */
export function moveRangeFor(state: BattleState, unit: Unit): ReachableTile[] {
  return reachableWithin(state.map, unit.at, unit.stats.move, {
    climb: unit.stats.jump,
    occupied: occupiedByOthers(state, unit),
  });
}

/**
 * The least-cost route from `unit` to `to`, or `null` when the tile is
 * unreachable within the soldier's Move budget. The origin-first path matches
 * what a `move` command expects.
 */
export function pathFor(state: BattleState, unit: Unit, to: Coord): Coord[] | null {
  const result = findPath(state.map, unit.at, to, {
    climb: unit.stats.jump,
    occupied: occupiedByOthers(state, unit),
    maxCost: unit.stats.move,
  });
  return result.found ? result.path.map((at) => ({ x: at.x, y: at.y })) : null;
}

/** The action menu for a soldier: every catalogue action, with affordability. */
export function actionOptionsFor(state: BattleState, unit: Unit): ActionOption[] {
  const allowed = unit.actionIds;
  return Object.values(state.abilities)
    .filter((spec) => allowed === undefined || allowed.includes(spec.id))
    .map((spec) => ({
      id: spec.id,
      spec,
      affordable: unit.mp >= spec.mpCost,
    }));
}

/**
 * The company's **General Orders** privileges with their remaining uses and the
 * engine's verdict on each (T191).
 *
 * A General Order is free — it is the company's privilege, not the soldier's
 * action — so these are offered even on a turn whose act slot is spent, and they
 * are priced by `canInvokeGeneralOrder` (lawless ground, an exhausted privilege,
 * nothing to waive). The Article shown is the one the engine will pick: the
 * first in force, in posting order.
 */
export function generalOrderOptionsFor(state: BattleState): GeneralOrderOption[] {
  const waives = state.rules.orders.articles[0]?.id;
  return state.generalOrders.holdings.map((holding) => ({
    id: holding.order.id,
    name: holding.order.name,
    description: holding.order.description,
    remaining: holding.remaining,
    uses: holding.order.uses ?? holding.remaining,
    waives: (waives === undefined ? null : asArticleId(waives)) as ArticleId | null,
    refusal: canInvokeGeneralOrder(state.generalOrders, state.rules.orders, holding.order.id),
  }));
}

/**
 * The company's **order cards**, each with the engine's verdict on whether the
 * posting can take it (T188).
 *
 * The name and rules text come from the authored pool by **Article id or card
 * kind**, because the engine command carries the card by value and not its
 * authored id: a Standing Order is identified by the Article it posts, a
 * Counter-Order by the Article it strikes. A card whose authored entry cannot
 * be found still renders (falling back to the Article's own name), so a
 * scenario-authored hand never produces a blank button.
 */
export function orderCardOptionsFor(state: BattleState): OrderCardOption[] {
  return state.orderCards.map((card, index) => {
    const authored = ORDER_CARD_LIST.find((entry) =>
      card.kind === "standingOrder"
        ? entry.kind === "standingOrder" && entry.articleId === card.article.id
        : entry.kind === "counterOrder" && entry.articleId === card.articleId,
    );
    const articleName =
      card.kind === "standingOrder"
        ? card.article.name
        : (state.rules.orders.articles.find((article) => article.id === card.articleId)?.name ??
          card.articleId);
    return {
      index,
      card,
      name:
        authored?.name ?? `${card.kind === "standingOrder" ? "Post" : "Strike"}: ${articleName}`,
      description: authored?.description ?? articleName,
      refusal: canPlayOrderCard(state.rules.orders, card),
    };
  });
}

/**
 * The Volleys the battle catalogues, with what the soldier can commit (T178).
 *
 * The catalogue is the battle's, not the soldier's (T177): membership already
 * means "somebody in the company brought this C-Ability", and the Honour cap is
 * what decides whether *this* soldier can open it. FFTA needs at least one
 * Judge Point before a combo can fire, so a soldier with an empty pool is
 * listed but unaffordable rather than hidden.
 */
export function volleyOptionsFor(state: BattleState, unit: Unit): VolleyOption[] {
  return Object.values(state.volleys).map((spec) => ({
    id: spec.id,
    spec,
    honourCap: unit.judgePoints,
    affordable: unit.judgePoints >= 1,
  }));
}

/**
 * The Guard Sorties the battle catalogues and whether each is callable (T178).
 *
 * Unlike a Volley there is no target and no commitment to choose — the cost is
 * the fixed ten Honour of FFTA's Totema (mapping §4) — so the option carries
 * the story gate and the affordability and nothing else.
 */
export function guardSortieOptionsFor(state: BattleState, unit: Unit): GuardSortieOption[] {
  return Object.values(state.guardSorties).map((spec) => ({
    id: spec.guardSortieId,
    spec,
    affordable: unit.judgePoints >= GUARD_SORTIE_COST,
    honourHave: unit.judgePoints,
    unlocked: state.rules.unlockedGuardSorties.some((id) => id === spec.guardSortieId),
    name: guardSortieName(spec.guardSortieId),
  }));
}

/**
 * The authored, player-facing name of a formation (mapping §14: the fiction is
 * data, never an id). Falls back to the id so a spec authored outside
 * `src/data/guards.ts` still renders something legible.
 */
function guardSortieName(id: GuardSortieId): string {
  return isGuardSortieKey(id) ? GUARD_SORTIES[id as GuardSortieKey].name : id;
}

/**
 * The per-turn budget for `unitId`, derived from the engine flags that
 * `validateCommand` enforces (T141). This is the one place the overlay reads
 * move-once / act-once from, so it can never drift from the engine: a march is
 * offered only while `hasMovedThisTurn` is false, and an action only while
 * `hasActedThisTurn` is false.
 *
 * A soldier that is not the current actor (or is out of action) reports an
 * untouched, fully closed budget — no flags and no slots — rather than leaking
 * the acting soldier's spent slots onto an inspected unit.
 */
export function turnBudgetFor(state: BattleState, unitId: UnitId | null): TurnBudget {
  const unit = unitId === null ? undefined : findUnit(state, unitId);
  const ownsTurn = unit !== undefined && state.currentActorId === unit.id && !isOutOfAction(unit);
  if (!ownsTurn) {
    return { hasMoved: false, hasActed: false, canMove: false, canAct: false };
  }
  return {
    hasMoved: state.hasMovedThisTurn,
    hasActed: state.hasActedThisTurn,
    canMove: !state.hasMovedThisTurn,
    canAct: !state.hasActedThisTurn,
  };
}

/**
 * Whether the selected soldier owns the Orders Tempo turn and can be given any
 * order at all (including a free `wait` / `face` / `hold`). Distinct from
 * `canAct`: a turn whose act slot is spent may still be closed, but no action
 * is offered (T141).
 */
function ownsTurn(controller: BattleController): boolean {
  if (controller.selectedUnitId === null) return false;
  if (controller.battle.currentActorId !== controller.selectedUnitId) return false;
  const unit = findUnit(controller.battle, controller.selectedUnitId);
  return unit !== undefined && !isOutOfAction(unit);
}

/* --------------------------------------------------------------------------
 * Internal construction helpers
 * ------------------------------------------------------------------------ */

/** A controller with no pending selection, in the phase `battle` implies. */
function idleState(battle: BattleState): BattleController {
  return {
    battle,
    phase: battle.phase === "finished" ? "finished" : "select",
    selectedUnitId: null,
    canAct: false,
    canMove: false,
    turnBudget: { hasMoved: false, hasActed: false, canMove: false, canAct: false },
    moveRange: [],
    actions: [],
    volleys: [],
    guardSorties: [],
    orderCards: [],
    generalOrders: [],
    pendingPath: null,
    pendingActionId: null,
    pendingKind: null,
    pendingHonour: 0,
    pendingGuardSortieId: null,
    pendingOrderCard: null,
    pendingGeneralOrderId: null,
    pendingTarget: null,
    targetTiles: [],
    cursor: null,
    lastCommands: [],
    lastEvents: [],
    lastRejection: null,
  };
}

/** Drop the current verdict so a fresh intent starts from a clean slate. */
function clearVerdict(controller: BattleController): BattleController {
  return controller.lastRejection === null ? controller : { ...controller, lastRejection: null };
}

/** Return `controller` with a typed rejection attached (no other change). */
function withRejection(
  controller: BattleController,
  reason: BattleRejectionReason,
  message: string,
): BattleController {
  return { ...controller, lastRejection: { reason, message } };
}

/** The selected soldier, or `null` when none is selected or it left the field. */
function selectedActor(controller: BattleController): Unit | null {
  if (controller.selectedUnitId === null) return null;
  return findUnit(controller.battle, controller.selectedUnitId) ?? null;
}

/** Reset to the idle screen after an order, preserving the dispatch record. */
function afterDispatch(
  controller: BattleController,
  battle: BattleState,
  commands: readonly Command[],
  events: readonly BattleEvent[],
  rejection: BattleRejection | null,
): BattleController {
  // Keep the opening/previous event stream only if the order dispatched nothing
  // and was refused, so the renderer can still drain it.
  const base = idleState(battle);
  const openingEvents = controller.lastEvents;
  return {
    ...base,
    lastCommands: commands,
    lastEvents: rejection !== null && events.length === 0 ? openingEvents : events,
    lastRejection: rejection,
  };
}

/* --------------------------------------------------------------------------
 * Creation
 * ------------------------------------------------------------------------ */

/**
 * Build the initial controller for a battle, announcing its opening events
 * (`battleStarted`, deployment, first `turnStarted`) up front so the overlay can
 * paint the field immediately. The phase starts at `select` (or `finished` for
 * an already-concluded battle).
 */
export function createBattleController(battle: BattleState): BattleController {
  const begun = beginBattle(battle);
  return { ...idleState(begun.state), lastEvents: begun.events };
}

/* --------------------------------------------------------------------------
 * Selection
 * ------------------------------------------------------------------------ */

/**
 * Select a deployed soldier. Selecting the soldier whose Orders Tempo turn it
 * is unlocks the parts of the turn budget still open (T141): the move range
 * while the move slot is unspent and the action menu while the act slot is
 * unspent. Selecting anyone else shows their information read-only.
 *
 * Refuses with `unknown-unit` for an id that is not deployed.
 */
export function selectUnit(controller: BattleController, unitId: UnitId): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = findUnit(controller.battle, unitId);
  if (unit === undefined) {
    return withRejection(controller, "unknown-unit", `no soldier "${unitId}" is deployed`);
  }

  const budget = turnBudgetFor(controller.battle, unitId);
  return {
    ...clearVerdict(controller),
    phase: "command",
    selectedUnitId: unitId,
    canAct: budget.canAct,
    canMove: budget.canMove,
    turnBudget: budget,
    // Both halves of the turn are read from the engine budget (T141): a turn
    // that already marched hides its move range, and one that already acted
    // hides its action menu — including when a mid-turn save is loaded here.
    moveRange: budget.canMove ? moveRangeFor(controller.battle, unit) : [],
    actions: budget.canAct ? actionOptionsFor(controller.battle, unit) : [],
    // T178 — the Honour orders are offered on the same budget: a turn that has
    // already acted hides its Volleys and formations along with its actions.
    volleys: budget.canAct ? volleyOptionsFor(controller.battle, unit) : [],
    guardSorties: budget.canAct ? guardSortieOptionsFor(controller.battle, unit) : [],
    orderCards: budget.canAct ? orderCardOptionsFor(controller.battle) : [],
    // T191 — a privilege is the company's, so it does not ride on the soldier's
    // act budget: it is offered whenever the soldier owns the turn at all.
    generalOrders: generalOrderOptionsFor(controller.battle),
    pendingPath: null,
    pendingActionId: null,
    pendingTarget: null,
    targetTiles: [],
  };
}

/** Move the UI cursor to a tile (ignored when the tile is off the battlefield). */
export function setCursor(controller: BattleController, at: Coord | null): BattleController {
  if (at === null) return { ...controller, cursor: null };
  if (!inBounds(controller.battle.map.grid, at)) return controller;
  return { ...controller, cursor: { x: at.x, y: at.y } };
}

/* --------------------------------------------------------------------------
 * Turn planning
 * ------------------------------------------------------------------------ */

/**
 * Plan a march to `at`, showing the path preview. The destination must be
 * reachable within the selected soldier's Move budget (terrain, Climb and
 * occupied tiles all considered); otherwise the intent is refused with
 * `illegal-move` and the controller is unchanged.
 *
 * The machine always sits in `move` until the march is committed or cancelled:
 * an action can never be staged against a preview, because it must resolve from
 * the soldier's committed tile (T139).
 */
export function planMove(controller: BattleController, at: Coord): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (!controller.turnBudget.canMove) {
    return withRejection(controller, "already-moved", `${unit.name} has already marched this turn`);
  }
  if (controller.phase !== "command" && controller.phase !== "move") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before planning a move",
    );
  }
  if (!inBounds(controller.battle.map.grid, at)) {
    return withRejection(
      controller,
      "invalid-target",
      `{ x: ${at.x}, y: ${at.y} } is outside the battlefield`,
    );
  }

  const path = pathFor(controller.battle, unit, at);
  if (path === null) {
    return withRejection(
      controller,
      "illegal-move",
      `${unit.name} cannot reach { x: ${at.x}, y: ${at.y} } with Move ${unit.stats.move}`,
    );
  }

  const next = clearVerdict(controller);
  return {
    ...next,
    phase: "move",
    pendingPath: path,
    pendingActionId: null,
    pendingTarget: null,
    targetTiles: [],
    cursor: { x: at.x, y: at.y },
  };
}

/**
 * Aim an action from the selected soldier's menu. Its Élan cost is checked
 * immediately (refused with `insufficient-elan`), then the machine enters
 * `target` and exposes {@link BattleController.targetTiles} for the overlay to
 * highlight.
 *
 * Targeting is **state-only** (T139): the reach is computed from the soldier's
 * current `unit.at`, i.e. the tile it actually stands on. A march that is only
 * previewed cannot be folded into the action — the player must commit
 * ({@link commitMarch}) or cancel it first, and the intent is refused with
 * `unsupported` while the machine is in `move`.
 */
export function chooseAction(controller: BattleController, abilityId: AbilityId): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (controller.phase === "move") {
    return withRejection(
      controller,
      "unsupported",
      "commit or cancel the previewed march before choosing an action",
    );
  }
  if (controller.phase !== "command") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before choosing an action",
    );
  }

  const spec = actionSpecOf(controller.battle, abilityId);
  if (spec === undefined) {
    return withRejection(controller, "unknown-ability", `this battle has no action "${abilityId}"`);
  }
  if (!controller.turnBudget.canAct) {
    return withRejection(controller, "already-acted", `${unit.name} has already acted this turn`);
  }
  if (unit.mp < spec.mpCost) {
    return withRejection(
      controller,
      "insufficient-elan",
      `${unit.name} needs ${spec.mpCost} Élan but has ${unit.mp}`,
    );
  }

  return {
    ...clearVerdict(controller),
    phase: "target",
    pendingActionId: abilityId,
    pendingKind: "act",
    pendingHonour: 0,
    pendingTarget: null,
    targetTiles: tilesInRange(controller.battle.map, unit.at, { min: 0, max: spec.range }),
  };
}

/* --------------------------------------------------------------------------
 * The Honour orders (T178)
 * ------------------------------------------------------------------------ */

/**
 * Open a **Volley** (FFTA Combo, mapping §6): stage the soldier's chosen volley
 * and enter the targeting phase with **one** Honour committed.
 *
 * The commitment is deliberately not the whole pool — FFTA lets the player
 * choose, and D23 makes more Honour worth strictly more damage, so the safe
 * default is the minimum and the player raises it with
 * {@link setVolleyHonour}. Refusals mirror the engine's own validation
 * (`insufficient-honour`, `unknown-ability`, `already-acted`), so the menu can
 * never stage an order `step` would bounce.
 */
export function chooseVolley(controller: BattleController, abilityId: AbilityId): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (controller.phase !== "command") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before opening a Volley",
    );
  }
  const spec = controller.battle.volleys[abilityId];
  if (spec === undefined) {
    return withRejection(controller, "unknown-ability", `this battle has no Volley "${abilityId}"`);
  }
  if (!controller.turnBudget.canAct) {
    return withRejection(controller, "already-acted", `${unit.name} has already acted this turn`);
  }
  if (unit.judgePoints < 1) {
    return withRejection(
      controller,
      "insufficient-honour",
      `${unit.name} needs at least one Honour to open a Volley`,
    );
  }

  return {
    ...clearVerdict(controller),
    phase: "target",
    pendingActionId: abilityId,
    pendingKind: "volley",
    pendingHonour: 1,
    pendingTarget: null,
    targetTiles: tilesInRange(controller.battle.map, unit.at, { min: 0, max: spec.range }),
  };
}

/**
 * Commit `honour` to the staged Volley, clamped to `[1, the soldier's pool]`.
 *
 * Clamping rather than rejecting keeps the stepper simple (hammering "more"
 * stops at the pool) while still refusing a zero commitment — FFTA opens fire
 * only with at least one Judge Point.
 */
export function setVolleyHonour(controller: BattleController, honour: number): BattleController {
  if (controller.pendingKind !== "volley") return controller;
  const unit = selectedActor(controller);
  if (unit === null) return controller;
  const clamped = Math.max(1, Math.min(Math.trunc(honour), unit.judgePoints));
  return { ...clearVerdict(controller), pendingHonour: clamped };
}

/**
 * Call a **Guard Sortie** (FFTA Totema, mapping §4). The formation strikes the
 * whole field, so there is no target to pick: the order goes straight to the
 * confirm phase, exactly as FFTA's Totema does.
 *
 * Three refusals, all mirroring the engine: the soldier must still have its act
 * slot, the story must have unlocked the formation, and the pool must hold the
 * fixed ten Honour.
 */
export function chooseGuardSortie(
  controller: BattleController,
  guardSortieId: GuardSortieId,
): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (controller.phase !== "command") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before calling a Guard Sortie",
    );
  }
  const spec = controller.battle.guardSorties[guardSortieId];
  if (spec === undefined) {
    return withRejection(
      controller,
      "unknown-ability",
      `this battle knows no Guard Sortie "${guardSortieId}"`,
    );
  }
  if (!controller.turnBudget.canAct) {
    return withRejection(controller, "already-acted", `${unit.name} has already acted this turn`);
  }
  if (!controller.battle.rules.unlockedGuardSorties.some((id) => id === guardSortieId)) {
    return withRejection(
      controller,
      "guard-sortie-locked",
      `the ${guardSortieId} formation has not been unlocked by the story`,
    );
  }
  if (unit.judgePoints < GUARD_SORTIE_COST) {
    return withRejection(
      controller,
      "insufficient-honour",
      `${unit.name} needs ${GUARD_SORTIE_COST} Honour to call a Guard Sortie but has ${unit.judgePoints}`,
    );
  }

  return {
    ...clearVerdict(controller),
    phase: "confirm",
    pendingActionId: null,
    pendingKind: "guardSortie",
    pendingHonour: 0,
    pendingTarget: null,
    targetTiles: [],
    pendingGuardSortieId: guardSortieId,
  };
}

/**
 * Play an **order card** (FFTA Law / Anti-Law card, T184/T188): post one more
 * Article, or strike an active one, for the rest of the battle.
 *
 * A card has no target — the card *is* its target — so it goes straight to the
 * confirm phase, exactly as a Guard Sortie does. The engine's own
 * `canPlayOrderCard` verdict decides the refusal, so a greyed button and a
 * rejected command always say the same thing.
 */
export function chooseOrderCard(controller: BattleController, index: number): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (controller.phase !== "command") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before playing an order card",
    );
  }
  const option = controller.orderCards[index];
  if (option === undefined) {
    return withRejection(controller, "unknown-ability", `the hand holds no card ${index}`);
  }
  if (!controller.turnBudget.canAct) {
    return withRejection(controller, "already-acted", `${unit.name} has already acted this turn`);
  }
  if (option.refusal !== null) {
    return withRejection(
      controller,
      option.refusal === "lawless" ? "lawless" : "order-card-refused",
      option.description,
    );
  }

  return {
    ...clearVerdict(controller),
    phase: "confirm",
    pendingActionId: null,
    pendingKind: "orderCard",
    pendingHonour: 0,
    pendingTarget: null,
    pendingGuardSortieId: null,
    pendingOrderCard: option.card,
    targetTiles: [],
  };
}

/**
 * Invoke a **General Order** (FFTA Advanced Law, T064/T191): waive one Article
 * of War for the rest of the battle, without spending the soldier's turn.
 *
 * The order is dispatched immediately rather than staged: the engine picks the
 * Article (the first in force), so there is nothing to aim and nothing to
 * confirm, and the soldier keeps both its slots afterwards.
 */
export function invokeGeneralOrderById(
  controller: BattleController,
  orderId: GeneralOrderId,
): BattleController {
  if (controller.phase === "finished") return controller;

  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  if (controller.phase !== "command" && controller.phase !== "move") {
    return withRejection(
      controller,
      "unsupported",
      "finish the current order before invoking a General Order",
    );
  }
  const option = controller.generalOrders.find((entry) => entry.id === orderId);
  if (option === undefined) {
    return withRejection(
      controller,
      "unknown-ability",
      "the company does not hold that General Order",
    );
  }
  if (option.refusal !== null) {
    return withRejection(
      controller,
      option.refusal === "lawless" ? "lawless" : "general-order-refused",
      option.description,
    );
  }

  const dispatched = dispatchSingle(controller, (unitId) => ({
    kind: "generalOrder",
    unitId,
    orderId,
  }));
  if (dispatched.lastRejection !== null) return dispatched;
  // A privilege does not close the turn (T190), so keep the soldier selected and
  // its orders on screen: the player still has a march and an act to spend.
  return dispatched.battle.currentActorId === unit.id
    ? selectUnit(dispatched, unit.id)
    : dispatched;
}

/**
 * Pick the target for the aimed action, completing the turn plan. The engine
 * re-validates the target on commit; this only records the player's choice and
 * advances to `confirm`.
 */
export function chooseTarget(controller: BattleController, target: Target): BattleController {
  if (controller.phase !== "target" || controller.pendingActionId === null) {
    return withRejection(
      controller,
      "invalid-target",
      "choose an action before choosing its target",
    );
  }
  return { ...clearVerdict(controller), phase: "confirm", pendingTarget: target };
}

/**
 * Aim and fire an action in one call: `chooseAction` → `chooseTarget` →
 * `confirmOrder`. A convenience for scripted/test play and the AI; the UI uses
 * the three steps so it can show the targeting overlay. Dispatches a single
 * `act` (T139): any march must already be committed, because the action
 * resolves from the soldier's current tile.
 */
export function act(
  controller: BattleController,
  abilityId: AbilityId,
  target: Target = { kind: "self" },
): BattleController {
  const aimed = chooseAction(controller, abilityId);
  if (aimed.lastRejection !== null) return aimed;
  const targeted = chooseTarget(aimed, target);
  if (targeted.lastRejection !== null) return targeted;
  return confirmOrder(targeted);
}

/**
 * Aim and fire a **Volley** in one call: {@link chooseVolley} →
 * {@link chooseTarget} → {@link confirmOrder}, with the Honour commitment
 * clamped by {@link setVolleyHonour}. The UI uses the steps so it can show the
 * targeting overlay and the commitment; scripted play and tests use this.
 */
export function volley(
  controller: BattleController,
  abilityId: AbilityId,
  target: Target,
  honour = 1,
): BattleController {
  const staged = chooseVolley(controller, abilityId);
  if (staged.lastRejection !== null) return staged;
  const committed = setVolleyHonour(staged, honour);
  const targeted = chooseTarget(committed, target);
  if (targeted.lastRejection !== null) return targeted;
  return confirmOrder(targeted);
}

/**
 * Call a **Guard Sortie** in one call: {@link chooseGuardSortie} →
 * {@link confirmOrder}. There is no target to pick, so this is two steps.
 */
export function callGuardSortie(
  controller: BattleController,
  guardSortieId: GuardSortieId,
): BattleController {
  const staged = chooseGuardSortie(controller, guardSortieId);
  if (staged.lastRejection !== null) return staged;
  return confirmOrder(staged);
}

/* --------------------------------------------------------------------------
 * Confirming and dispatching
 * ------------------------------------------------------------------------ */

/**
 * Commit the planned order as real engine commands. A previewed march is
 * committed immediately as a single `move` (T138), leaving the same soldier in
 * `command` with its action menu; a confirmed action is dispatched as a single
 * `act` from the tile the soldier currently occupies (T139). The two halves of
 * a turn are therefore always two separate dispatches — never one bundled
 * `[move, act]`.
 *
 * On success the machine either keeps the soldier selected after a march or
 * returns to `select` after an action, recording the commands and events for
 * the renderer. A rejected order leaves the battle as it was (or as far as it
 * got) and surfaces the engine's {@link BattleRejection}.
 */
export function confirmOrder(controller: BattleController): BattleController {
  if (controller.phase === "move") return commitMarch(controller);
  if (controller.phase !== "confirm") {
    return withRejection(controller, "unsupported", "no order is ready to confirm");
  }
  return dispatchPlan(controller);
}

/**
 * Commit a previewed march and keep the same soldier's turn open (T138). The
 * destination is dispatched through `step` as exactly one `move` command; the
 * engine records `hasMovedThisTurn`, so the controller returns to the same
 * soldier's `command` phase with the march range hidden and the action menu
 * still available. Cancelling a preview never reaches this intent.
 */
export function commitMarch(controller: BattleController): BattleController {
  if (controller.phase === "finished") return controller;
  if (controller.phase !== "move" || controller.pendingPath === null) {
    return withRejection(controller, "unsupported", "no march is ready to commit");
  }

  const actorId = controller.selectedUnitId;
  if (actorId === null) {
    return withRejection(controller, "unknown-unit", "no soldier is selected");
  }

  const command: Command = {
    kind: "move",
    unitId: actorId,
    path: controller.pendingPath.map((at) => ({ x: at.x, y: at.y })),
  };
  const result = step(controller.battle, command);
  if (result.rejection !== undefined) {
    return withRejection(controller, result.rejection.reason, result.rejection.message);
  }

  // Re-select the same soldier from the committed state: `selectUnit` hides the
  // spent move range (`hasMovedThisTurn`) while keeping the action menu up.
  const resumed = selectUnit({ ...controller, battle: result.state }, actorId);
  return {
    ...resumed,
    lastCommands: [command],
    lastEvents: result.events,
    lastRejection: null,
  };
}

/** Apply a single engine command (wait/face/hold) for the selected soldier. */
function dispatchSingle(
  controller: BattleController,
  makeCommand: (unitId: UnitId) => Command,
): BattleController {
  if (controller.phase === "finished") return controller;
  const unit = selectedActor(controller);
  if (unit === null || !ownsTurn(controller)) {
    return withRejection(controller, "not-your-turn", "select the soldier whose turn it is first");
  }
  return dispatchCommands(controller, [makeCommand(unit.id)]);
}

/** Dispatch an ordered list of commands through `step`, collecting the result. */
function dispatchCommands(
  controller: BattleController,
  commands: readonly Command[],
): BattleController {
  let battle = controller.battle;
  let events: BattleEvent[] = [];
  let rejection: BattleRejection | null = null;

  for (const command of commands) {
    const result = step(battle, command);
    if (result.rejection !== undefined) {
      rejection = result.rejection;
      break;
    }
    battle = result.state;
    events = [...events, ...result.events];
  }

  return afterDispatch(controller, battle, commands, events, rejection);
}

/**
 * Confirm the staged action and dispatch exactly one `act` command through
 * `step`. The action path is state-only (T139): a previewed march is never
 * folded in here — {@link commitMarch} is the only way to move on the player
 * path, and the action resolves from the tile the soldier already occupies.
 * (The engine still accepts a folded `ActCommand.move` for AI/replay use; the
 * controller simply never builds one.)
 */
function dispatchPlan(controller: BattleController): BattleController {
  const actorId = controller.selectedUnitId;
  if (actorId === null) {
    return withRejection(controller, "unknown-unit", "no soldier is selected");
  }
  const actor = findUnit(controller.battle, actorId);
  if (actor === undefined) {
    return withRejection(controller, "unknown-unit", `no soldier "${actorId}" is deployed`);
  }
  if (controller.pendingPath !== null) {
    return withRejection(
      controller,
      "unsupported",
      "commit or cancel the previewed march before confirming an action",
    );
  }
  // T178 — the staged order decides the command: a plain action, a Volley that
  // carries its Honour commitment, or a whole-field Guard Sortie that needs no
  // target at all.
  const command = stagedCommand(controller, actorId);
  if (command === null) {
    // A march is committed on its own by `commitMarch`; never close it with a
    // synthetic `wait` on the player path (T138).
    return withRejection(controller, "unsupported", "no order is ready to confirm");
  }
  return dispatchCommands(controller, [command]);
}

/**
 * The one command the staged plan will dispatch (T178), or `null` when nothing
 * is staged.
 *
 * A **Volley** re-commits `pendingHonour`, clamped by the engine on commit; a
 * **Guard Sortie** names its formation and needs no target. Everything else is
 * the ordinary `act` from the aimed tile (T139 — the march is always committed
 * before an action is staged).
 */
function stagedCommand(controller: BattleController, actorId: UnitId): Command | null {
  switch (controller.pendingKind) {
    case "guardSortie":
      if (controller.pendingGuardSortieId === null) return null;
      return {
        kind: "guardSortie",
        unitId: actorId,
        guardSortieId: controller.pendingGuardSortieId,
      };
    case "volley":
      if (controller.pendingActionId === null) return null;
      return {
        kind: "volley",
        unitId: actorId,
        abilityId: controller.pendingActionId,
        target: controller.pendingTarget ?? { kind: "self" },
        honour: controller.pendingHonour,
      };
    case "orderCard":
      if (controller.pendingOrderCard === null) return null;
      return { kind: "orderCard", unitId: actorId, card: controller.pendingOrderCard };
    case "act":
      if (controller.pendingActionId === null) return null;
      return {
        kind: "act",
        unitId: actorId,
        abilityId: controller.pendingActionId,
        target: controller.pendingTarget ?? { kind: "self" },
      };
    default:
      return null;
  }
}

/* --------------------------------------------------------------------------
 * Orders that need no target
 * ------------------------------------------------------------------------ */

/**
 * Whether the selected soldier owns an open Orders Tempo turn that can be
 * passed right now. This is the End Turn control's visibility gate (T140): a
 * march is optional, so the button stays available while a march is only
 * previewed (`move`) or has already been spent (`command`). Aiming (`target`),
 * confirming, a finished battle, or a read-only selection all refuse it.
 */
export function canEndTurn(controller: BattleController): boolean {
  return ownsTurn(controller) && (controller.phase === "command" || controller.phase === "move");
}

/** Pass the selected soldier's turn (FFTA `Wait`) — the End Turn control. */
export function waitOrder(controller: BattleController): BattleController {
  return dispatchSingle(controller, (unitId) => ({ kind: "wait", unitId }));
}

/** Brace in place (FFTA `Defend` → **Hold/Braced**, T026). */
export function holdOrder(controller: BattleController): BattleController {
  return dispatchSingle(controller, (unitId) => ({ kind: "hold", unitId }));
}

/** Turn in place to `facing` (mapping §12). */
export function faceOrder(controller: BattleController, facing: Facing): BattleController {
  return dispatchSingle(controller, (unitId) => ({ kind: "face", unitId, facing }));
}

/* --------------------------------------------------------------------------
 * Backing out
 * ------------------------------------------------------------------------ */

/**
 * Back out of the current step, one phase at a time: `target` → `command`,
 * `move` → `command`, `command` → `select`, `confirm` → `target`. A completed
 * order is not undone — use it before confirming. A previewed march is never
 * folded into an action, so backing out of `target` always returns to
 * `command` (T139).
 */
export function cancel(controller: BattleController): BattleController {
  switch (controller.phase) {
    case "target":
      return {
        ...clearVerdict(controller),
        phase: "command",
        pendingActionId: null,
        pendingKind: null,
        pendingHonour: 0,
        pendingGuardSortieId: null,
        pendingOrderCard: null,
        pendingTarget: null,
        targetTiles: [],
      };
    case "confirm":
      // A Guard Sortie and an order card have no targeting step to back into:
      // they return to the orders list, exactly as choosing them did.
      if (controller.pendingKind === "guardSortie" || controller.pendingKind === "orderCard") {
        return {
          ...clearVerdict(controller),
          phase: "command",
          pendingKind: null,
          pendingHonour: 0,
          pendingGuardSortieId: null,
          pendingOrderCard: null,
          pendingTarget: null,
          targetTiles: [],
        };
      }
      return {
        ...clearVerdict(controller),
        phase: "target",
        pendingTarget: null,
        pendingHonour: controller.pendingKind === "volley" ? controller.pendingHonour : 0,
      };
    case "move":
      return { ...clearVerdict(controller), phase: "command", pendingPath: null };
    case "command":
      return {
        ...clearVerdict(controller),
        phase: "select",
        selectedUnitId: null,
        canAct: false,
        canMove: false,
        turnBudget: { hasMoved: false, hasActed: false, canMove: false, canAct: false },
        moveRange: [],
        actions: [],
      };
    default:
      return controller;
  }
}
