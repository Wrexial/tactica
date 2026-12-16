/**
 * Utility-based AI (T095) — the decision-maker for hostile and auto-battled
 * soldiers.
 *
 * The AI is a **client of the engine**, never a second rules system
 * (`agents.md` §7): it reads a {@link BattleState}, enumerates the legal orders
 * the current actor could issue, weighs each one with a small, tunable scoring
 * function, and hands the winner back as ordinary {@link Command}s. Those
 * commands are then committed through `step` exactly as a player's would be, so
 * a battle driven by the AI is as deterministic and replayable as one driven by
 * a human.
 *
 * ## Why utility scoring
 *
 * FFTA's tactical AI (and our retheme of it, mapping §11–§12) is not a script:
 * a trooper weighs how much hurt it can do, whether the blow will finish a
 * target, how dangerous that target is, and whether the ground it must stand on
 * exposes it to the enemy's next volley. {@link scoreCandidate} makes those
 * trade-offs explicit:
 *
 * - **expected damage** — the hit-weighted damage the order would land, summed
 *   across every hostile it catches (mirroring the T086 forecast so the AI and
 *   the confirm prompt never disagree).
 * - **kill potential** — a bonus, scaled by the victim's {@link targetThreat},
 *   for finishing a soldier off. This is why an otherwise equal AI prefers the
 *   finishing stroke over a fresh wound.
 * - **threat** — the danger a damaged target represents, so a gun section
 *   silences the battery before it chases a skirmisher.
 * - **positioning** — elevation, flank/rear bearing and sight-blocking cover,
 *   minus the expected return fire the destination invites.
 *
 * ## Content-driven knobs
 *
 * The weights are data, not branches (`agents.md` §2). Enemy troops carry an
 * authored `aiProfile` (`src/data/enemies/profiles.ts`) describing their
 * temperament; {@link weightsFromProfile} turns those coarse knobs
 * (`aggression`, `flankBias`, `holdGround`, ...) into a {@link UtilityWeights}
 * block. A hand-authored override passed through
 * {@link UtilityOptions.weights} always wins, so tests and scenario authors can
 * pin behaviour exactly.
 *
 * ## Contracts (`agents.md` §2, §7, §9)
 *
 * - **Pure and deterministic** — no DOM, no I/O, no `Math.random`, no `Date`.
 *   Destinations, abilities and targets are enumerated in stable orders and
 *   ties keep the first-seen candidate, so the same battle always yields the
 *   same plan.
 * - **Legal by construction, verified by the engine** — candidates are built
 *   only from the actor's true move range and the battle's ability catalogue,
 *   and {@link chooseTurn} replays the winning commands through `step` before
 *   returning them. If the engine would refuse the plan it falls back to a
 *   `wait`, so the AI can never issue an illegal order.
 * - **No mutation** — the input state is only read; planning returns a fresh
 *   value and leaves the battle byte-identical.
 *
 * ## Articles of War (T096)
 *
 * A soldier fights under the day's **Articles of War** (mapping §9): the
 * Provost Marshal issues a **Reprimand** (Yellow) or **Court-Martial** (Red)
 * for a forbidden act, and a Red Card removes the offender from the field. A
 * competent AI therefore refuses to plan a turn that would breach a standing
 * order — unless the soldier holds a **Commission** (the Colours, FFTA's Boss
 * Medal), which caps escalation at a Reprimand and makes violations free of
 * consequence.
 *
 * Callers pass the battle's posting ({@link UtilityOptions.orders}, a
 * {@link BattleOrders} value) and any held medals ({@link
 * UtilityOptions.commissions}). Each candidate's action and march are projected
 * into the same {@link ArticleSubject} facts the Provost rules on (reusing the
 * tested T056 {@link detectArticles}), and a breach 	extbf{disqualifies} the
 * candidate for an uncommissioned soldier. A commissioned soldier skips that
 * filter. With no posting supplied the AI is entirely law-agnostic, exactly as
 * before.
 *
 * ## Support, consumables & Élan (T097)
 *
 * Damage is not the whole turn. The `./heuristics` module supplies the
 * judgements the raw terms cannot: medicine is valued by what it *actually*
 * restores (no overheal) and by how close the patient is to falling; a fresh
 * buff is worth a priority, a duplicate one nothing; a **consumable** carries
 * a scarcity penalty so limited kit is rationed until the need is urgent; and
 * an order that would spend the soldier down into **Shaken** or **Routed**
 * (Élan is morale, mapping §5, decision D4) is penalised. Each candidate's
 * forecast is run through {@link evaluateAbility}, and the resulting
 * priorities are folded into {@link CandidateScore} under their own weights.
 *
 * Reference: `docs/wiki/pages/Final_Fantasy_Tactics_Advance_jobs.md` (job/AI
 * behaviour is largely emergent), `docs/wiki/pages/Law_system_(Tactics_
 * Advance).md` (forbidden acts, the Boss Medal), mapping §9 and §11–§12. The
 * scoring shape is **authored balance data**, not scraped gospel (`agents.md`
 * §3, §10).
 */

import type { ElementKey, WeaponType } from "../data/schema";
import type { EnemyAiProfileDef } from "../data/enemies/profiles";
import type { BattleOrders } from "../engine/actions/orders";
import type { GuardSortieSpec } from "../engine/actions/guardSortie";
import {
  scaleVolleyPower,
  scaleVolleySpec,
  volleyLinkRange,
  type VolleySpec,
} from "../engine/actions/volley";
import { GUARD_SORTIE_COST } from "../engine/rules/honour";
import { canAfford, type ActionSpec } from "../engine/actions/resolve";
import { findUnit, step, type BattleState } from "../engine/battle";
import type { Command, Target } from "../engine/commands";
import { coordEquals, manhattanDistance, type Coord } from "../engine/grid";
import {
  asArticleId,
  type AbilityId,
  type ArticleId,
  type GuardSortieId,
  type UnitId,
} from "../engine/ids";
import { findPath, reachableWithin } from "../engine/pathfinding";
import { blocksSightAt, heightAt } from "../engine/terrain";
import {
  articleSubjectOfAction,
  detectArticles,
  isCommissioned,
  type ArticleActionView,
  type ArticleEffectView,
  type ArticleMatch,
  type ArticleSubject,
  type Commissions,
} from "../engine/rules/articles";
import { areHostile, isAllyTarget, isEnemyTarget, type TargetActor } from "../engine/targeting";
import { isOutOfAction, type Unit } from "../engine/unit";
import {
  forecastAbility,
  type ForecastAbilitySpec,
  type ForecastOptions,
} from "../ui/battleForecast";
import {
  classifyAbility,
  elanCostPenalty,
  evaluateAbility,
  type HeuristicEvaluation,
} from "./heuristics";

/* --------------------------------------------------------------------------
 * Errors
 * ------------------------------------------------------------------------ */

/**
 * Thrown when the AI is asked to plan for a soldier who is not deployed, or
 * when an authored weight block is malformed. These are programmer/content
 * mistakes, not in-world illegal orders — those become a `wait` fallback.
 */
export class AiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiError";
  }
}

/* --------------------------------------------------------------------------
 * Weights (authored balance data)
 * ------------------------------------------------------------------------ */

/**
 * The tunable coefficients behind {@link scoreCandidate}. Every term is
 * additive on a shared integer scale so a change is easy to reason about; the
 * defaults are deliberately coarse and in the spirit of the AI profiles'
 * "temperament" knobs (`src/data/enemies/profiles.ts`).
 */
export interface UtilityWeights {
  /** Value per point of hit-weighted damage dealt to hostiles. */
  readonly damage: number;
  /** Value per point of victim threat when the blow would finish them. */
  readonly kill: number;
  /** Value per point of threat represented by every hostile the blow damages. */
  readonly threat: number;
  /** Value per point of medicine actually restored to an ally. */
  readonly healing: number;
  /** Value per point of the urgency bonus on a heal (T097). */
  readonly healUrgency: number;
  /** Value per point of fresh buff priority placed on an ally (T097). */
  readonly buff: number;
  /** Value per point of harmful conditions lifted from an ally (T097). */
  readonly cleanse: number;
  /** Value per point of revive priority for a fallen ally (T097). */
  readonly revive: number;
  /** Penalty per point of consumable scarcity — rationing limited kit (T097). */
  readonly consumable: number;
  /** Penalty per point of the Élan/morale cost of an order (T097). */
  readonly elan: number;
  /** Penalty per point of hit-weighted damage the order would deal an ally. */
  readonly friendlyFire: number;
  /**
   * Penalty per tick of the order's **charge time** (mapping §12). A delayed
   * action can be dodged by a target that marches off the recorded tile (peer
   * lesson L4, T125), so a slow charge is worth less than an immediate one;
   * without this term the AI over-values heavy charged ordnance and spends a
   * battle winding up strikes that whiff.
   */
  readonly charge: number;
  /** Value per elevation layer held over an engaged target. */
  readonly elevation: number;
  /** Value per flanking point (side = 1, rear = 2) against an engaged target. */
  readonly flank: number;
  /** Value for ending the turn on a sight-blocking (cover) tile. */
  readonly cover: number;
  /** Penalty per point of expected return fire at the destination. */
  readonly exposure: number;
  /** Penalty per movement point spent, so equal plans favour shorter marches. */
  readonly moveCost: number;
  /** Penalty per tile of distance from the nearest hostile (advance plans only). */
  readonly advance: number;
  /**
   * Extra penalty per tile of distance from the nearest hostile when the
   * soldier's side **owes the attack** on a clocked objective (T216, see
   * {@link owesTheAttack}). The `exposure` penalty is dropped while pressing:
   * a side that loses by waiting out a `survive`/`defend` clock cannot dig in
   * and hope the return fire misses.
   */
  readonly press: number;
  /**
   * Penalty per point of **isolation** at the destination (T154): enemies that
   * could reach the tile next turn beyond the allies that could support it.
   * Discourages a fast soldier from feeding into a held position alone.
   */
  readonly isolation: number;
  /**
   * Value of standing on, or closing to, the mission's objective tile (T160).
   * Scored for `capture` and `defend` only, for both sides: the company must
   * take or hold the point and the enemy must contest it.
   */
  readonly objective: number;
  /**
   * Value paid to the **defending** side for ending its turn on a `defend`
   * objective's tile (T216). The company loses the action the instant an enemy
   * stands on the point, so this is authored larger than a single attack: the
   * soldier holding the ground does not abandon it to chase a shot.
   */
  readonly garrison: number;
  /** Small bonus for bracing in place when no attack presents itself. */
  readonly brace: number;
}

/**
 * The balanced default weights. Tuned so a genuine attack dominates any purely
 * positional consideration, while a lethal stroke outranks an equivalent
 * non-lethal one. The Phase 13 balance pass owns the final numbers.
 */
export const DEFAULT_UTILITY_WEIGHTS: UtilityWeights = {
  damage: 4,
  kill: 25,
  threat: 3,
  healing: 3,
  healUrgency: 2,
  buff: 3,
  cleanse: 5,
  revive: 8,
  consumable: 1,
  elan: 1,
  friendlyFire: 40,
  elevation: 2,
  flank: 4,
  cover: 3,
  exposure: 3,
  moveCost: 1,
  advance: 3,
  press: 6,
  isolation: 1,
  objective: 6,
  garrison: 800,
  brace: 2,
  charge: 12,
};

/** Clamp a value into the inclusive `[low, high]` integer band. */
function clampInt(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, Math.round(value)));
}

/**
 * Turn an authored troop temperament (`EnemyAiProfileDef`, T091) into concrete
 * {@link UtilityWeights}. Content stays the behaviour contract (`agents.md`
 * §2): a `fanatic` presses and never holds, an `artillery` crew keeps its
 * distance and values elevation, a `defensive` line refuses needless marches.
 *
 * The mapping is intentionally readable rather than clever — each knob bends
 * one or two weights:
 *
 * - `aggression` raises the value of kills and of closing to contact, and
 *   lowers the caution applied to return fire;
 * - `rangedBias` tempers how far a unit is willing to march (`advance`);
 * - `flankBias` raises the flank weight;
 * - `holdGround` raises the movement penalty and cuts the advance term.
 */
export function weightsFromProfile(profile: EnemyAiProfileDef): UtilityWeights {
  const aggression = clampInt(profile.aggression, 0, 100) / 100;
  const caution = 1 - aggression;
  const ranged = clampInt(profile.rangedBias, 0, 100) / 100;

  return {
    ...DEFAULT_UTILITY_WEIGHTS,
    kill: DEFAULT_UTILITY_WEIGHTS.kill + Math.round(15 * aggression),
    threat: DEFAULT_UTILITY_WEIGHTS.threat + Math.round(2 * aggression),
    flank: DEFAULT_UTILITY_WEIGHTS.flank + Math.round(profile.flankBias / 20),
    elevation: DEFAULT_UTILITY_WEIGHTS.elevation + Math.round(ranged * 2),
    exposure: DEFAULT_UTILITY_WEIGHTS.exposure + Math.round(4 * caution),
    moveCost: profile.holdGround ? 4 : DEFAULT_UTILITY_WEIGHTS.moveCost,
    advance: profile.holdGround
      ? 1
      : DEFAULT_UTILITY_WEIGHTS.advance + Math.round(3 * aggression - 2 * ranged),
  };
}

/**
 * An action the AI may consider: the T086 {@link ForecastAbilitySpec} plus the
 * Article-bearing fields the battle's minimal catalogue omits — an explicit
 * `element`, the weapon family an attack is made with, and any top-level
 * `inflicts` conditions. A full authored `AbilityDef` (T089) is structurally
 * assignable, so content can hand the AI its real definitions and the AI will
 * see exactly the facts the Provost Marshal would judge (T056).
 */
export interface UtilityAbilitySpec extends ForecastAbilitySpec {
  /** Elemental property declared at the action level (`AbilityDef.element`). */
  readonly element?: ElementKey;
  /** Weapon family an attack is made with (`AbilityDef` omits it; content adds it). */
  readonly weaponType?: WeaponType;
  /** Conditions the action inflicts (`AbilityDef.inflicts`). */
  readonly inflicts?: readonly string[];
  /** Conditions the action removes (`AbilityDef.cleanses`). */
  readonly cleanses?: readonly string[];
  /**
   * A single-use item (T097): using it spends limited stores rather than only
   * Élan, so the AI rations it against the urgency of the need.
   */
  readonly consumable?: boolean;
  /** Remaining charges for a consumable; omitted treats it as in stock. */
  readonly charges?: number;
}

/**
 * Options for the utility AI.
 *
 * Everything is optional: with no options the AI uses {@link
 * DEFAULT_UTILITY_WEIGHTS} and the battle's own action catalogue, which is what
 * the tests and the demo scenario rely on.
 */
export interface UtilityOptions {
  /** Override individual weights; merged over the profile/default block. */
  readonly weights?: Partial<UtilityWeights>;
  /**
   * The actor's authored temperament. When supplied it seeds the weights via
   * {@link weightsFromProfile}; {@link weights} still takes precedence.
   */
  readonly profile?: EnemyAiProfileDef;
  /**
   * Richer action data than the battle's minimal catalogue. Content can pass
   * full {@link UtilityAbilitySpec}s here to expose target rules and effects
   * (heals, buffs, AoE) the catalogue may omit. Falls back to
   * `state.abilities`.
   */
  readonly abilities?: Readonly<Record<string, UtilityAbilitySpec>>;
  /** Hooks passed straight to the T086 forecast (affinities, evasion, reactions). */
  readonly forecast?: ForecastOptions;
  /**
   * The Articles of War in force today (T055/T063). When supplied, the AI
   * rules out any candidate that would breach a forbidding Article, unless the
   * acting soldier holds a **Commission** ({@link commissions}). Omit it — the
   * default — for a law-agnostic AI or a lawless No-Man's Land.
   */
  readonly orders?: BattleOrders;
  /**
   * Soldiers holding a **Commission** (FFTA's Boss Medal, T059), immune to the
   * Court-Martial. A commissioned soldier is not filtered for breaches, so it
   * may break standing orders freely; everyone else avoids them.
   */
  readonly commissions?: Commissions;
  /**
   * Hard cap on the number of destination tiles explored for a plan (T099).
   * Reachable tiles are explored cheapest-first, so a budget keeps a decision
   * within a frame on a large battlefield. Omit it (or pass a non-positive
   * value) for no cap. `DifficultyDef.searchLimit` sets this per difficulty
   * tier.
   */
  readonly maxDestinations?: number;
  /**
   * Which-ranked candidate to return, best first (T099). `0` or omitted returns
   * the best plan; `1` the second-best, and so on. A seeded difficulty tier
   * (`chooseTurnWithDifficulty`) uses this to model a **mistake** as taking a
   * worse option from the *same* legal, scored candidate set — so a blunder is
   * always a valid but inferior plan. Out-of-range values clamp to the
   * best/worst candidate.
   */
  readonly rank?: number;
}

/** Merge profile/default weights with any explicit override. */
function resolveWeights(options: UtilityOptions): UtilityWeights {
  const base =
    options.profile === undefined ? DEFAULT_UTILITY_WEIGHTS : weightsFromProfile(options.profile);
  return { ...base, ...options.weights };
}

/* --------------------------------------------------------------------------
 * Threat & exposure
 * ------------------------------------------------------------------------ */

/**
 * How dangerous a soldier is to the enemy, as a single integer: its offensive
 * stats (`atk + mag`). It is the yardstick behind both the **kill** and
 * **threat** score terms, so a battery that can level a line outrank a lone
 * picket even when their hit points are equal.
 *
 * A soldier already out of action represents no threat.
 */
export function targetThreat(unit: Unit): number {
  if (isOutOfAction(unit)) return 0;
  return Math.max(0, unit.stats.atk) + Math.max(0, unit.stats.mag);
}

/* --------------------------------------------------------------------------
 * Articles of War
 * ------------------------------------------------------------------------ */

/**
 * Project one action into the {@link ArticleActionView} the T056 rules read.
 * Elements, weapon family and inflicted conditions are gathered from the
 * action-level fields and from every authored effect, so an ability that both
 * strikes with a rifle and inflicts Bleeding exposes both facts. A `condition`
 * effect contributes the condition it applies, matching how resolution will
 * judge it.
 */
function articleActionViewOf(actor: Unit, spec: UtilityAbilitySpec): ArticleActionView {
  const effects: ArticleEffectView[] = [];
  if (spec.inflicts !== undefined && spec.inflicts.length > 0) {
    effects.push({ inflicts: spec.inflicts });
  }
  for (const effect of spec.effects ?? []) {
    switch (effect.kind) {
      case "steel":
      case "powder":
      case "weapon":
        effects.push({
          ...(effect.element === undefined ? {} : { element: effect.element }),
          ...(effect.inflicts === undefined ? {} : { inflicts: effect.inflicts }),
        });
        break;
      case "condition":
        effects.push({ inflicts: [effect.conditionId] });
        break;
      default:
        break;
    }
  }

  return {
    id: spec.id,
    ...(spec.element === undefined ? {} : { element: spec.element }),
    ...(spec.weaponType === undefined ? {} : { weaponType: spec.weaponType }),
    ...(actor.postId === undefined ? {} : { postId: actor.postId }),
    ...(effects.length > 0 ? { effects } : {}),
  };
}

/**
 * The Article facts a candidate exposes: the action's own facts (id, element,
 * weapon family, inflicted conditions and the actor's post) plus the `move`
 * fact when the plan includes a march. A march with no follow-up order exposes
 * only `move` — a hold or wait exposes nothing, so an idle soldier can never be
 * judged as if it had acted.
 *
 * Pure: the soldier and spec are only read. Exported so callers can preview why
 * a plan would be refused (AI traces, a debug overlay).
 */
export function articleSubjectForCandidate(
  actor: Unit,
  spec: UtilityAbilitySpec | null,
  moved: boolean,
): ArticleSubject {
  const base: ArticleSubject =
    spec === null ? {} : articleSubjectOfAction(articleActionViewOf(actor, spec));
  return moved ? { ...base, moved: true } : base;
}

/**
 * The active forbidding Articles a subject would break, in posting order. An
 * absent posting or a **lawless** No-Man's Land (no Provost, mapping §9) yields
 * an empty list — there is no one to judge and nothing to avoid. Reuses the
 * tested T056 {@link detectArticles}, so the AI and the Provost Marshal agree
 * on what a breach is.
 */
export function articleBreaches(
  orders: BattleOrders | undefined,
  subject: ArticleSubject,
): readonly ArticleMatch[] {
  if (orders === undefined || orders.lawless) return [];
  return detectArticles(orders.articles, subject).broken;
}

/** The branded ids of the Articles in a breach list, in posting order. */
function breachedArticleIds(breaches: readonly ArticleMatch[]): ArticleId[] {
  return breaches.map((match) => asArticleId(match.article.id));
}

/** Replace one soldier in the deployed list, preserving order. */
function withUnitAt(state: BattleState, unit: Unit, at: Coord): BattleState {
  const placed: Unit = { ...unit, at: { ...at } };
  return { ...state, units: state.units.map((entry) => (entry.id === unit.id ? placed : entry)) };
}

/**
 * Every tile another **in-action** soldier currently occupies; the mover's own
 * is ignored. Out-of-action soldiers do not block ground (T146), so the AI and
 * the engine's move validator plan through the same map.
 */
function occupiedByOthers(state: BattleState, mover: Unit): Coord[] {
  return state.units
    .filter((unit) => unit.id !== mover.id && !isOutOfAction(unit))
    .map((unit) => ({ x: unit.at.x, y: unit.at.y }));
}

/** The actions the AI may consider, richest source first. */
function abilitySpecs(state: BattleState, options: UtilityOptions): readonly UtilityAbilitySpec[] {
  const source: Readonly<Record<string, ActionSpec | UtilityAbilitySpec>> =
    options.abilities ?? state.abilities;
  return Object.values(source) as readonly UtilityAbilitySpec[];
}

/**
 * Whether `unit` may order `abilityId` (T229). The battle catalogue is the union
 * of everyone's actions; a deployed soldier carries their own list in
 * `actionIds`, and an absent list (authored fixtures, the demo sandbox) allows
 * the whole catalogue as before.
 */
function knowsAbility(unit: Unit, abilityId: AbilityId): boolean {
  return unit.actionIds === undefined || unit.actionIds.includes(abilityId);
}

/** The soldier named by `unitId`, or a loud failure (the AI must know its world). */
function requireUnit(state: BattleState, unitId: UnitId, label: string): Unit {
  const unit = findUnit(state, unitId);
  if (unit === undefined) {
    throw new AiError(`${label} "${unitId}" is not deployed in this battle`);
  }
  return unit;
}

/**
 * The expected return fire a soldier would suffer standing on `at`: for each
 * hostile, the single most damaging order it could land on that tile next
 * turn, summed across the hostile side.
 *
 * This reuses the T086 forecast, so "exposure" is measured with the same
 * damage, hit-chance and range rules the battle will actually resolve — no
 * separate threat model can drift from the engine. A hostile is assumed to act
 * from where it currently stands (movement is ignored) and to spend its turn on
 * its best single strike, which keeps the figure honest and the cost bounded.
 *
 * Pure: the battle is copied, never mutated. The actor itself is ignored, so a
 * soldier is never counted as its own threat.
 */
export function exposureAt(
  state: BattleState,
  unit: Unit,
  at: Coord,
  options: UtilityOptions = {},
): number {
  const placedState = withUnitAt(state, unit, at);
  const placed = requireUnit(placedState, unit.id, "soldier");
  const specs = abilitySpecs(placedState, options);

  let total = 0;
  for (const hostile of placedState.units) {
    if (
      hostile.id === placed.id ||
      isOutOfAction(hostile) ||
      !areHostile(hostile.side, placed.side)
    ) {
      continue;
    }

    let worst = 0;
    for (const spec of specs) {
      if (!knowsAbility(hostile, spec.id)) continue;
      if (!canAfford(hostile, spec)) continue;
      const forecast = forecastAbility(
        placedState,
        hostile,
        spec,
        { kind: "unit", unitId: placed.id },
        options.forecast,
      );
      if (!forecast.ok) continue;
      const hit = forecast.targets.find((entry) => entry.unitId === placed.id);
      if (hit !== undefined && hit.expectedDamage > worst) worst = hit.expectedDamage;
    }
    total += worst;
  }
  return total;
}

/** Chebyshev-free distance from `at` to the nearest standing hostile, or `0`. */
/**
 * How many tiles away an ally can be and still count as **support** (T154).
 * Three tiles is roughly one turn of movement for the reference Speed/Move
 * range, so a soldier inside it can be reinforced before the enemy finishes
 * the argument.
 */
export const ISOLATION_SUPPORT_RADIUS = 3;

/**
 * Numerical exposure at `at` (T154): hostiles that could reach the tile on
 * their next turn minus living allies within
 * {@link ISOLATION_SUPPORT_RADIUS}, floored at zero. Reach is the enemy's Move
 * plus one, since it may move *and* strike. Neutral arbiters are not hostiles,
 * and out-of-action soldiers count for neither side.
 *
 * Exposed so the scoring breakdown can show the term and a test can pin it
 * without running a whole turn.
 */
export function isolationAt(state: BattleState, actor: Unit, at: Coord): number {
  let threats = 0;
  let support = 0;
  for (const unit of state.units) {
    if (isOutOfAction(unit) || unit.id === actor.id) continue;
    const distance = manhattanDistance(at, unit.at);
    if (areHostile(unit.side, actor.side)) {
      if (distance <= unit.stats.move + 1) threats += 1;
    } else if (unit.side === actor.side && distance <= ISOLATION_SUPPORT_RADIUS) {
      support += 1;
    }
  }
  return Math.max(0, threats - support);
}

/** How far from the objective tile the pull still scores (T160). */
export const OBJECTIVE_PULL_RANGE = 4;

/**
 * The tile a `capture` or `defend` objective is fought over, or `null` when
 * the battle's objective has no point to hold (annihilation, rout, survive, or
 * no objective at all). Exposed so the scorer and tests share one definition.
 */
export function objectiveTileOf(state: BattleState): Coord | null {
  const objective = state.objective?.objective;
  if (objective === undefined) return null;
  if (objective.kind === "capture" || objective.kind === "defend") {
    return { x: objective.at.x, y: objective.at.y };
  }
  return null;
}

/**
 * Whether `actor`'s side **owes the attack** on the battle's objective (T216).
 *
 * On a `survive` or `defend` board the company wins by letting the clock run
 * out (or by holding the defended tile), so a hostile company that holds its
 * own ground loses without a fight. The **enemy** therefore owes the attack and
 * the company does not. Every other objective — a sandbox (`null`),
 * `annihilation`, `rout`, `capture` — has no clock that inaction loses, so
 * nobody owes the attack and the ordinary scorer applies.
 *
 * Exported so the scorer and tests share one definition.
 */
export function owesTheAttack(state: BattleState, actor: Unit): boolean {
  const objective = state.objective?.objective;
  if (objective === undefined) return false;
  if (objective.kind !== "survive" && objective.kind !== "defend") return false;
  return actor.side === "enemy";
}

/**
 * Whether `actor` is the side **holding** a `defend` objective's ground (T216):
 * the company on a defend board. Its soldiers pay the `garrison` weight for
 * ending the turn on the defended tile so the point is never left empty.
 * `false` for every other objective and for the attacking enemy.
 */
export function holdsTheGround(state: BattleState, actor: Unit): boolean {
  const objective = state.objective?.objective;
  if (objective === undefined || objective.kind !== "defend") return false;
  return actor.side === "company";
}

/**
 * The integer pull of an objective tile for a plan that moves from `from` to
 * `destination` (T160). It is the number of tiles the march closes on the point
 * (signed, clamped to ±{@link OBJECTIVE_PULL_RANGE}) plus a holding bonus of
 * {@link OBJECTIVE_PULL_RANGE} for ending on the tile itself.
 *
 * Closing rather than raw distance keeps a gradient at any range: a soldier on
 * the far side of the map still scores for marching toward the point, and the
 * final step onto it is worth the most.
 *
 * ```ts
 * // 12 tiles away, stepping 4 closer → +4.
 * objectivePull(coord(0, 0), coord(4, 4), coord(6, 6)); // 4
 * // Standing on the point → +4 closing +4 holding = +8.
 * objectivePull(coord(4, 4), coord(6, 6), coord(6, 6)); // 8
 * ```
 */
export function objectivePull(from: Coord, destination: Coord, tile: Coord): number {
  const closed = manhattanDistance(from, tile) - manhattanDistance(destination, tile);
  const clamped = Math.max(-OBJECTIVE_PULL_RANGE, Math.min(OBJECTIVE_PULL_RANGE, closed));
  const holding = manhattanDistance(destination, tile) === 0 ? OBJECTIVE_PULL_RANGE : 0;
  return clamped + holding;
}

function nearestHostileDistance(state: BattleState, actor: Unit, at: Coord): number {
  let best = Number.POSITIVE_INFINITY;
  for (const unit of state.units) {
    if (isOutOfAction(unit) || !areHostile(unit.side, actor.side)) continue;
    const distance = manhattanDistance(at, unit.at);
    if (distance < best) best = distance;
  }
  return best === Number.POSITIVE_INFINITY ? 0 : best;
}

/* --------------------------------------------------------------------------
 * Candidate scores
 * ------------------------------------------------------------------------ */

/**
 * The auditable breakdown behind one candidate's {@link CandidateScore.total}.
 * Keeping every term visible makes the AI explainable (and unit-testable): a
 * reviewer can see *why* a stroke was chosen without replaying the arithmetic.
 */
export interface CandidateScore {
  /** Hit-weighted damage the order would deal to hostiles. */
  readonly expectedDamage: number;
  /** Summed {@link targetThreat} of every hostile the order would finish. */
  readonly killThreat: number;
  /** Summed {@link targetThreat} of every hostile the order would damage. */
  readonly engagedThreat: number;
  /** Medicine actually restored to allies (no overheal, T097). */
  readonly healing: number;
  /** Urgency-weighted bonus on top of {@link healing} (T097). */
  readonly healUrgency: number;
  /** Priority for fresh buffs placed on allies (T097). */
  readonly buffValue: number;
  /** Priority for harmful conditions lifted from allies (T097). */
  readonly cleanseValue: number;
  /** Priority for reviving fallen allies (T097). */
  readonly reviveValue: number;
  /** Buffs that would duplicate a condition the ally already carries (T097). */
  readonly redundantBuffs: number;
  /** Scarcity penalty for spending a limited consumable (T097). */
  readonly consumablePenalty: number;
  /** Élan/morale penalty for the order's cost (T097). */
  readonly elanPenalty: number;
  /** Charge-time penalty charged once per order (mapping §12). */
  readonly chargePenalty: number;
  /** Hit-weighted damage the order would deal to allies (area fire). */
  readonly friendlyFire: number;
  /** Summed elevation advantage (layers) over engaged targets. */
  readonly elevation: number;
  /** Summed flank/rear points (side = 1, rear = 2) over engaged targets. */
  readonly flank: number;
  /** `1` when the destination tile blocks sight (cover), else `0`. */
  readonly cover: number;
  /** Expected return fire at the destination (see {@link exposureAt}). */
  readonly exposure: number;
  /** Movement points spent reaching the destination. */
  readonly moveCost: number;
  /** Tiles to the nearest hostile (advance plans only; `0` when engaged). */
  readonly proximity: number;
  /**
   * Whether the soldier's side owes the attack on a clocked objective (T216):
   * `true` for the enemy on a `survive`/`defend` board, which drops the
   * `exposure` penalty, adds the `press` term and refuses the brace bonus.
   */
  readonly pressing: boolean;
  /**
   * Numerical exposure at the destination (T154): enemies that could reach it
   * next turn minus allies standing within
   * {@link ISOLATION_SUPPORT_RADIUS}, floored at zero.
   */
  readonly isolation: number;
  /**
   * Pull toward the mission objective tile (T160): how many tiles closer to the
   * point the destination stands (signed, clamped to
   * {@link OBJECTIVE_PULL_RANGE}), plus a holding bonus for standing on it.
   * `0` for objectives that have no point to hold.
   */
  readonly objective: number;
  /** `1` when the defending side ends its turn on a `defend` tile, else `0` (T216). */
  readonly garrison: number;
  /** Active forbidding Articles the plan would break, in posting order. */
  readonly breaches: readonly ArticleId[];
  /** `true` when at least one active forbidding Article would be broken. */
  readonly unlawful: boolean;
  /** The weighted total the AI maximises. */
  readonly total: number;
}

/** What a candidate plans to do once it has reached its destination. */
export type UtilityIntent = "act" | "hold" | "advance" | "wait";

/** An evaluated plan: a destination, an optional order, and its score. */
export interface UtilityCandidate {
  /** The acting soldier. */
  readonly unitId: UnitId;
  /** Where the plan would leave the soldier standing. */
  readonly destination: Coord;
  /** Movement points spent reaching {@link destination}. */
  readonly moveCost: number;
  /** The order to use at the destination, or `null` for a march/hold. */
  readonly abilityId: AbilityId | null;
  /** The order's target, when {@link abilityId} is set. */
  readonly target: Target | null;
  /**
   * The **Honour order** this candidate issues, when it is one (T181): a Volley
   * with its commitment, or a Guard Sortie. `null` for every ordinary action,
   * march and hold, which is why the rest of the scorer needs no special case.
   */
  readonly honourOrder: HonourOrder | null;
  /** What the candidate intends to do. */
  readonly intent: UtilityIntent;
  /** The full scoring breakdown. */
  readonly score: CandidateScore;
}

/** The Honour order a candidate would issue (T181). */
export type HonourOrder =
  | {
      readonly kind: "volley";
      readonly abilityId: AbilityId;
      /** Honour committed; the whole pool, per D23's "more Honour, more damage". */
      readonly honour: number;
    }
  | { readonly kind: "guardSortie"; readonly guardSortieId: GuardSortieId };

/** Inputs to {@link scoreCandidate}, gathered so the function stays pure. */
interface ScoreInputs {
  readonly state: BattleState;
  readonly actor: Unit;
  /** Where the soldier started the turn (before the candidate march). */
  readonly origin: Coord;
  readonly destination: Coord;
  readonly moveCost: number;
  readonly exposure: number;
  readonly intent: UtilityIntent;
  readonly forecast: ReturnType<typeof forecastAbility> | null;
  readonly breaches: readonly ArticleMatch[];
  readonly weights: UtilityWeights;
  /** Support/consumable priorities from T097, or `null` for a pure march. */
  readonly evaluation: HeuristicEvaluation | null;
  /** T097 Élan/morale penalty for the order's cost (`0` for a march). */
  readonly elanPenalty: number;
  /** Ticks the order spends charging before it lands (`0` for a march/hold). */
  readonly chargeTime: number;
}

/**
 * Score one evaluated plan against the {@link UtilityWeights}, returning the
 * full breakdown. See the module header for the meaning of each term. This is
 * the single place the AI's values live, which is what makes its behaviour
 * tunable and testable.
 */
function scoreCandidate(inputs: ScoreInputs): CandidateScore {
  const {
    state,
    actor,
    destination,
    moveCost,
    exposure,
    intent,
    forecast,
    breaches,
    weights,
    evaluation,
    elanPenalty,
    chargeTime,
  } = inputs;

  let expectedDamage = 0;
  let killThreat = 0;
  let engagedThreat = 0;
  let friendlyFire = 0;
  let elevation = 0;
  let flank = 0;

  if (forecast !== null) {
    for (const target of forecast.targets) {
      if (target.hostile) {
        if (target.expectedDamage <= 0) continue;
        expectedDamage += target.expectedDamage;
        const victim = state.units.find((unit) => unit.id === target.unitId);
        if (victim === undefined) continue;
        engagedThreat += targetThreat(victim);
        if (target.lethal) killThreat += targetThreat(victim);
        elevation += heightAt(state.map, destination) - heightAt(state.map, victim.at);
        if (target.facing === "side") flank += 1;
        else if (target.facing === "rear") flank += 2;
      } else {
        // Medicine and buffs are valued from the T097 evaluation below, which
        // caps the restore at the target's missing HP and scores duplicates.
        friendlyFire += target.expectedDamage;
      }
    }
  }

  // Support priorities (T097). A pure march has no evaluation and scores none.
  const healing = evaluation?.effectiveHealing ?? 0;
  const healUrgency = evaluation?.healUrgency ?? 0;
  const buffValue = evaluation?.buffValue ?? 0;
  const cleanseValue = evaluation?.cleanseValue ?? 0;
  const reviveValue = evaluation?.reviveValue ?? 0;
  const redundantBuffs = evaluation?.redundantBuffs ?? 0;
  const consumablePenalty = evaluation?.consumablePenalty ?? 0;
  const chargePenalty = weights.charge * chargeTime;

  const cover = blocksSightAt(state.map, destination) ? 1 : 0;
  const engaged =
    expectedDamage > 0 || healing > 0 || buffValue > 0 || cleanseValue > 0 || reviveValue > 0;
  const proximity = engaged ? 0 : nearestHostileDistance(state, actor, destination);
  const pressing = owesTheAttack(state, actor);
  const isolation = isolationAt(state, actor, destination);
  const objectiveTile = objectiveTileOf(state);
  const objective =
    objectiveTile === null ? 0 : objectivePull(inputs.origin, destination, objectiveTile);
  const garrison =
    holdsTheGround(state, actor) &&
    objectiveTile !== null &&
    coordEquals(destination, objectiveTile)
      ? 1
      : 0;

  // T216 — a side that owes the attack cannot wait out the clock: it stops
  // paying for return fire (`exposure`), closes harder (`press`) and does not
  // brace, so a `survive`/`defend` board is decided by play rather than by the
  // attackers standing on their deployment tiles.
  const exposureTerm = pressing ? 0 : weights.exposure * exposure;
  const pressTerm = pressing ? weights.press * proximity : 0;
  const braceTerm = intent === "hold" && !pressing ? weights.brace : 0;

  const total =
    weights.damage * expectedDamage +
    weights.kill * killThreat +
    weights.threat * engagedThreat +
    weights.healing * healing +
    weights.healUrgency * healUrgency +
    weights.buff * buffValue +
    weights.cleanse * cleanseValue +
    weights.revive * reviveValue -
    weights.consumable * consumablePenalty -
    weights.elan * elanPenalty -
    chargePenalty -
    weights.friendlyFire * friendlyFire +
    weights.elevation * elevation +
    weights.flank * flank +
    weights.cover * cover -
    exposureTerm -
    weights.moveCost * moveCost -
    weights.advance * proximity -
    pressTerm -
    weights.isolation * isolation +
    weights.objective * objective +
    weights.garrison * garrison +
    braceTerm;

  return {
    expectedDamage,
    killThreat,
    engagedThreat,
    healing,
    healUrgency,
    buffValue,
    cleanseValue,
    reviveValue,
    redundantBuffs,
    consumablePenalty,
    elanPenalty,
    chargePenalty,
    friendlyFire,
    elevation,
    flank,
    cover,
    exposure,
    moveCost,
    proximity,
    pressing,
    isolation,
    objective,
    garrison,
    breaches: breachedArticleIds(breaches),
    unlawful: breaches.length > 0,
    total,
  };
}

/* --------------------------------------------------------------------------
 * Candidate enumeration
 * ------------------------------------------------------------------------ */

/**
 * The {@link Target}s worth trying for `spec` from `actor`. Affiliation comes
 * from the action's authored rule (defaulting to `"enemy"`, matching the
 * forecast); a `"tile"` action is aimed at every occupied tile so clusters and
 * friend/foe alike are considered.
 *
 * Soldiers out of action are skipped — there is nothing to gain from naming a
 * casualty. Order is field order, so candidate ties resolve deterministically.
 */
function targetSelections(state: BattleState, actor: Unit, spec: ForecastAbilitySpec): Target[] {
  const filter = spec.target ?? "enemy";
  const selections: Target[] = [];
  const actorAsTarget: TargetActor = actor;

  for (const unit of state.units) {
    if (isOutOfAction(unit)) continue;
    switch (filter) {
      case "self":
        if (unit.id === actor.id) selections.push({ kind: "self" });
        break;
      case "ally":
        if (isAllyTarget(actorAsTarget, unit)) {
          selections.push({ kind: "unit", unitId: unit.id });
        }
        break;
      case "enemy":
        if (isEnemyTarget(actorAsTarget, unit)) {
          selections.push({ kind: "unit", unitId: unit.id });
        }
        break;
      case "any":
        if (isAllyTarget(actorAsTarget, unit) || isEnemyTarget(actorAsTarget, unit)) {
          selections.push({ kind: "unit", unitId: unit.id });
        }
        break;
      case "tile":
        selections.push({ kind: "tile", at: { x: unit.at.x, y: unit.at.y } });
        break;
    }
  }

  // A `"self"` action always has its own tile to fall back on.
  if (selections.length === 0 && filter === "self") selections.push({ kind: "self" });
  return selections;
}

/** Where a soldier may end its march, cheapest first (deterministic order). */
function destinationsFor(state: BattleState, actor: Unit): { at: Coord; cost: number }[] {
  if (state.hasMovedThisTurn) {
    return [{ at: { x: actor.at.x, y: actor.at.y }, cost: 0 }];
  }
  return reachableWithin(state.map, actor.at, actor.stats.move, {
    climb: actor.stats.jump,
    occupied: occupiedByOthers(state, actor),
  }).map((tile) => ({ at: { x: tile.at.x, y: tile.at.y }, cost: tile.cost }));
}

/**
 * Cap a cheapest-first destination list to at most `limit` tiles (T099). A
 * non-positive or absent limit means **no cap**, so the existing behaviour is
 * unchanged unless a difficulty tier asks for a budget.
 */
function boundDestinations(
  destinations: readonly { at: Coord; cost: number }[],
  limit: number | undefined,
): { at: Coord; cost: number }[] {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return [...destinations];
  const cap = Math.max(1, Math.floor(limit));
  return destinations.slice(0, cap);
}

/**
 * Choose the winning candidate at `rank` (0 = best). Candidates are ranked by
 * descending score, with the first-seen candidate winning a tie — so rank `0`
 * is exactly the plan the AI used to keep and rank `n` stoops to successively
 * worse (but still legal) plans. A rank beyond the shortlist clamps to the
 * worst candidate; a negative rank is treated as `0`. Pure and deterministic.
 */
function selectCandidate(
  candidates: readonly UtilityCandidate[],
  rank: number | undefined,
): UtilityCandidate | null {
  if (candidates.length === 0) return null;
  const wanted = rank === undefined || !Number.isFinite(rank) ? 0 : Math.floor(rank);
  const target = Math.max(0, Math.min(wanted, candidates.length - 1));
  const ranked = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => b.candidate.score.total - a.candidate.score.total || a.index - b.index);
  return ranked[target]?.candidate ?? null;
}

/* --------------------------------------------------------------------------
 * Commands
 * ------------------------------------------------------------------------ */

/** Build the real, replayable command log for a winning candidate. */
/**
 * The **Honour orders** an AI soldier may consider at `destination` (T181).
 *
 * Honour is earned from play (T175) and spent on Volleys and Guard Sorties
 * (T177), so an AI that never enumerates them banks a pool it can never use. The
 * two orders are enumerated here with the same rules the player's controller
 * applies:
 *
 * - a **Volley** needs the battle's catalogue entry, at least one Honour, and
 *   the whole pool is committed — D23 makes every point worth +40% power on
 *   every shot, so committing all of it is the dominant play;
 * - a **Guard Sortie** needs its spec, the story unlock (T172) and the fixed ten
 *   Honour.
 *
 * A soldier that took a march this turn has spent the free move but still owns
 * its act, so both remain available; a soldier that was placed by a previewed
 * march is judged against the placement, exactly as its actions are.
 */
export function honourOrderCandidates(
  state: BattleState,
  actor: Unit,
  destination: Coord,
): readonly { readonly order: HonourOrder; readonly spec: UtilityAbilitySpec }[] {
  if (actor.judgePoints < 1) return [];
  const placed = withUnitAt(state, actor, destination);
  const placedActor = requireUnit(placed, actor.id, "soldier");
  const results: { order: HonourOrder; spec: UtilityAbilitySpec }[] = [];

  for (const spec of Object.values(state.volleys)) {
    if (placedActor.judgePoints < 1) break;
    const honour = placedActor.judgePoints;
    const linkers = volleyLinkRange(spec) > 0 ? DEFAULT_LINKERS_FOR_SCORING : 0;
    results.push({
      order: { kind: "volley", abilityId: spec.id, honour },
      spec: honourOrderSpec(spec, honour, linkers),
    });
  }

  const unlocked = state.rules.unlockedGuardSorties;
  const honour = placedActor.judgePoints;
  for (const spec of Object.values(state.guardSorties)) {
    if (honour < GUARD_SORTIE_COST) break;
    if (!unlocked.some((id) => id === spec.guardSortieId)) continue;
    results.push({
      order: { kind: "guardSortie", guardSortieId: spec.guardSortieId },
      spec: honourOrderSpec(spec, honour, 0),
    });
  }

  return results;
}

/**
 * Present a Volley or Guard Sortie spec to the forecast, which reads an
 * {@link ActionSpec}. A Volley's chain damage is *not* modelled here — the
 * forecast scores one participant's shot — so the AI treats a volley as the
 * heavier single shot it is, and the commitment bonus arrives through the
 * scaled power below rather than through a special case in the scorer.
 */
function honourOrderSpec(
  spec: VolleySpec | GuardSortieSpec,
  honour: number,
  linkers: number,
): UtilityAbilitySpec {
  if (isVolleySpec(spec)) {
    // The forecast reads `power`, so the D23 multiplier is folded into it here
    // and the scorer needs no special case: a committed volley is simply a
    // heavier shot. Chaining allies are counted, not fired.
    const scaled = scaleVolleyPower(spec.power, honour, linkers);
    return { ...spec, power: scaled, effects: scaleVolleySpec(spec, honour, linkers).effects };
  }
  return { ...spec, effects: [...spec.effects] };
}

/**
 * Forecast a **whole-field** formation (T181): the per-foe forecasts merged into
 * one, so a Guard Sortie is valued by the damage it does across the entire
 * hostile line rather than to a single target. The forecast's own shape already
 * carries a target list, so this sums the hostile entries and keeps the primary
 * (first) target's odds for the display fields.
 */
function wholeFieldForecast(
  state: BattleState,
  actor: Unit,
  spec: UtilityAbilitySpec,
  options: UtilityOptions,
): ReturnType<typeof forecastAbility> {
  let merged: ReturnType<typeof forecastAbility> | null = null;
  for (const foe of state.units) {
    if (isOutOfAction(foe) || !isEnemyTarget(actor, foe)) continue;
    const one = forecastAbility(
      state,
      actor,
      spec,
      { kind: "unit", unitId: foe.id },
      options.forecast,
    );
    if (!one.ok || one.targets.length === 0) continue;
    if (merged === null) {
      merged = { ...one, targets: [...one.targets] };
      continue;
    }
    merged = {
      ...merged,
      targets: [...merged.targets, ...one.targets],
      expectedDamage: merged.expectedDamage + one.expectedDamage,
      damage: merged.damage + one.damage,
      reactions: [...merged.reactions, ...one.reactions],
    };
  }
  // An empty field is not a target: the caller skips a formation with nothing
  // to strike, so this only runs with at least one foe.
  if (merged === null) {
    throw new AiError(`${spec.id} has no enemy to strike, which the caller must prevent`);
  }
  return merged;
}

/**
 * How many chaining allies the AI **assumes** when it values a Volley (T181).
 *
 * The forecaster resolves one participant's shot, so a volley's firing line is
 * worth a flat bonus rather than a per-ally simulation: one assumed linker is
 * the conservative reading of "adjacent allies chain in" (a volley with no
 * neighbour is still the initiator's shot). Authored balance data, recorded in
 * `docs/BALANCE.md`.
 */
export const DEFAULT_LINKERS_FOR_SCORING = 1;

/** Whether a catalogue entry is a Volley (it carries the chain range field). */
function isVolleySpec(spec: VolleySpec | GuardSortieSpec): spec is VolleySpec {
  return "linkRange" in spec || !("guardSortieId" in spec);
}

function commandsFor(state: BattleState, actor: Unit, candidate: UtilityCandidate): Command[] {
  const commands: Command[] = [];

  if (!coordEquals(candidate.destination, actor.at)) {
    const route = findPath(state.map, actor.at, candidate.destination, {
      climb: actor.stats.jump,
      occupied: occupiedByOthers(state, actor),
      maxCost: actor.stats.move,
    });
    if (!route.found) return [{ kind: "wait", unitId: actor.id }];
    commands.push({
      kind: "move",
      unitId: actor.id,
      path: route.path.map((at) => ({ x: at.x, y: at.y })),
    });
  }

  if (candidate.honourOrder !== null) {
    // A Honour order closes the turn exactly as an action does (T177); it costs
    // no Élan but its Honour was priced by the scorer.
    if (candidate.honourOrder.kind === "volley") {
      commands.push({
        kind: "volley",
        unitId: actor.id,
        abilityId: candidate.honourOrder.abilityId,
        target: candidate.target ?? { kind: "self" },
        honour: candidate.honourOrder.honour,
      });
    } else {
      commands.push({
        kind: "guardSortie",
        unitId: actor.id,
        guardSortieId: candidate.honourOrder.guardSortieId,
      });
    }
  } else if (candidate.abilityId !== null && candidate.target !== null) {
    commands.push({
      kind: "act",
      unitId: actor.id,
      abilityId: candidate.abilityId,
      target: candidate.target,
    });
  } else if (candidate.intent === "hold" && commands.length === 0) {
    commands.push({ kind: "hold", unitId: actor.id });
  } else {
    // A march with no follow-up must close the Orders Tempo turn (T115).
    commands.push({ kind: "wait", unitId: actor.id });
  }

  return commands;
}

/**
 * Guarantee the AI only ever issues orders the engine will accept: if the plan
 * is for the soldier who currently holds the Orders Tempo turn, replay it
 * through `step` and fall back to a plain `wait` the moment the engine refuses
 * a command. Plans for other soldiers (e.g. an ally being previewed before its
 * turn) are returned untouched.
 */
function ensureLegal(state: BattleState, actorId: UnitId, commands: readonly Command[]): Command[] {
  if (state.currentActorId !== actorId) return commands.map(copyCommand);
  let working = state;
  for (const command of commands) {
    const result = step(working, command);
    if (result.rejection !== undefined) {
      return [{ kind: "wait", unitId: actorId }];
    }
    working = result.state;
  }
  return commands.map(copyCommand);
}

/** Deep-copy a command so callers cannot alias engine-bound values. */
function copyCommand(command: Command): Command {
  switch (command.kind) {
    case "move":
      return { kind: "move", unitId: command.unitId, path: command.path.map((at) => ({ ...at })) };
    case "act":
      return {
        kind: "act",
        unitId: command.unitId,
        abilityId: command.abilityId,
        target:
          command.target.kind === "tile"
            ? { kind: "tile", at: { ...command.target.at } }
            : command.target.kind === "unit"
              ? { kind: "unit", unitId: command.target.unitId }
              : { kind: "self" },
      };
    case "wait":
      return { kind: "wait", unitId: command.unitId };
    case "face":
      return { kind: "face", unitId: command.unitId, facing: command.facing };
    case "hold":
      return { kind: "hold", unitId: command.unitId };
    case "volley":
      return {
        kind: "volley",
        unitId: command.unitId,
        abilityId: command.abilityId,
        target:
          command.target.kind === "tile"
            ? { kind: "tile", at: { ...command.target.at } }
            : command.target.kind === "unit"
              ? { kind: "unit", unitId: command.target.unitId }
              : { kind: "self" },
        honour: command.honour,
      };
    case "guardSortie":
      return {
        kind: "guardSortie",
        unitId: command.unitId,
        guardSortieId: command.guardSortieId,
      };
    case "orderCard":
      return {
        kind: "orderCard",
        unitId: command.unitId,
        card:
          command.card.kind === "standingOrder"
            ? { kind: "standingOrder", article: { ...command.card.article } }
            : { kind: "counterOrder", articleId: command.card.articleId },
      };
    case "generalOrder":
      return { kind: "generalOrder", unitId: command.unitId, orderId: command.orderId };
  }
}

/* --------------------------------------------------------------------------
 * The decision
 * ------------------------------------------------------------------------ */

/** A complete turn plan: the orders to issue, and the reasoning behind them. */
export interface TurnPlan {
  /** The soldier the plan is for. */
  readonly unitId: UnitId;
  /** The replayable command log, always legal for the current state. */
  readonly commands: readonly Command[];
  /** Where the plan would leave the soldier standing. */
  readonly destination: Coord;
  /** Movement points spent reaching {@link destination}. */
  readonly moveCost: number;
  /** The order to use, or `null` for a march/hold/wait. */
  readonly abilityId: AbilityId | null;
  /** The order's target, when {@link abilityId} is set. */
  readonly target: Target | null;
  /** What the plan intends to do. */
  readonly intent: UtilityIntent;
  /** The winning candidate's full scoring breakdown. */
  readonly score: CandidateScore;
  /** Active forbidding Articles the plan would break (empty for a clean plan). */
  readonly breaches: readonly ArticleId[];
  /** How many candidates were evaluated (for prompt traces and perf checks). */
  readonly considered: number;
}

/**
 * Plan one soldier's Orders Tempo turn: enumerate every legal march, action and
 * target, score them, and return the best as a replayable command log.
 *
 * The enumeration is:
 * 1. every tile the soldier can reach with its Move (the origin included);
 * 2. every affordable action in the battle's catalogue (or the richer
 *    {@link UtilityOptions.abilities} override);
 * 3. every legal target the action's affiliation rule admits, scored through
 *    the T086 forecast.
 *
 * A march with no follow-up and a brace are also considered, so a soldier with
 * no shot still advances or holds good ground rather than freezing. When the
 * caller supplies the day's posting ({@link UtilityOptions.orders}), every
 * candidate is judged against it and one that would break a forbidding Article
 * is discarded — unless the soldier holds a {@link UtilityOptions.commissions
 * Commission}, in which case it is free to violate. The winner is converted to
 * real commands and replayed through `step` before it is returned
 * ({@link ensureLegal}), so the AI issues only legal orders.
 *
 * ```ts
 * const plan = chooseTurn(battle, battle.currentActorId!);
 * for (const command of plan.commands) battle = step(battle, command).state;
 * ```
 *
 * Throws {@link AiError} only when `unitId` is not deployed — a caller bug, not
 * an in-world rejection.
 */
export function chooseTurn(
  state: BattleState,
  unitId: UnitId,
  options: UtilityOptions = {},
): TurnPlan {
  const actor = requireUnit(state, unitId, "soldier");
  const weights = resolveWeights(options);
  const specs = abilitySpecs(state, options);
  // T181 — the posting the battle actually judges against (T172) is the default,
  // so an AI-driven battle avoids breaches without every caller re-supplying the
  // day's Articles. An explicit `options.orders` still wins (a forecast pinned
  // to a different day). The same goes for the Commissions on the field.
  const orders = options.orders ?? state.rules.orders;
  const commissions = options.commissions ?? state.rules.commissions;
  // A commissioned soldier answers to no standing order: it may bank
  // Reprimands freely, so the breach filter is bypassed for it (T059/T096).
  const commissioned = isCommissioned(commissions, actor.id);

  const destinations = boundDestinations(destinationsFor(state, actor), options.maxDestinations);
  const origin: Coord = { x: actor.at.x, y: actor.at.y };

  const candidates: UtilityCandidate[] = [];
  const consider = (candidate: UtilityCandidate): void => {
    candidates.push(candidate);
  };

  for (const destination of destinations) {
    const placedState = withUnitAt(state, actor, destination.at);
    const placedActor = requireUnit(placedState, actor.id, "soldier");
    const exposure = exposureAt(state, actor, destination.at, options);
    const moved = !coordEquals(destination.at, origin);

    for (const spec of specs) {
      if (!knowsAbility(placedActor, spec.id)) continue;
      if (!canAfford(placedActor, spec)) continue;
      // A consumable with no charges left cannot be ordered at all (T097).
      if (!classifyAbility(spec).usable) continue;
      // Judge the order (and the march to reach it) before aiming it, so an
      // unlawful action is never even targeted at a foe.
      const breaches = articleBreaches(
        orders,
        articleSubjectForCandidate(placedActor, spec, moved),
      );
      if (!commissioned && breaches.length > 0) continue;
      for (const target of targetSelections(placedState, placedActor, spec)) {
        const forecast = forecastAbility(placedState, placedActor, spec, target, options.forecast);
        if (!forecast.ok || forecast.targets.length === 0) continue;
        // Support/consumable priorities (T097) and the Élan morale cost of
        // committing the order, judged against the placed soldier.
        const evaluation = evaluateAbility(placedState, spec, forecast);
        const elanPenalty = elanCostPenalty(placedActor, spec.mpCost);
        consider({
          unitId: actor.id,
          destination: destination.at,
          moveCost: destination.cost,
          abilityId: spec.id,
          target,
          honourOrder: null,
          intent: "act",
          score: scoreCandidate({
            state: placedState,
            actor: placedActor,
            origin,
            destination: destination.at,
            moveCost: destination.cost,
            exposure,
            intent: "act",
            forecast,
            breaches,
            weights,
            evaluation,
            elanPenalty,
            chargeTime: spec.chargeTime,
          }),
        });
      }
    }

    // T181 — the Honour orders: a Volley (aimed like any action) and a Guard
    // Sortie (whole field, so no target to choose). Both are judged against the
    // posting exactly as an action is, so a Volley that would breach an Article
    // is discarded rather than fired.
    for (const option of honourOrderCandidates(state, actor, destination.at)) {
      const breaches = articleBreaches(
        orders,
        articleSubjectForCandidate(placedActor, option.spec, moved),
      );
      if (!commissioned && breaches.length > 0) continue;

      if (option.order.kind === "guardSortie") {
        // A formation strikes every enemy, so it carries one candidate: the
        // forecast is run against the whole hostile line's primary target.
        const foe = state.units.find(
          (unit) => isEnemyTarget(placedActor, unit) && !isOutOfAction(unit),
        );
        if (foe === undefined) continue;
        const target: Target = { kind: "unit", unitId: foe.id };
        const forecast = forecastAbility(
          placedState,
          placedActor,
          option.spec,
          target,
          options.forecast,
        );
        if (!forecast.ok) continue;
        consider({
          unitId: actor.id,
          destination: destination.at,
          moveCost: destination.cost,
          abilityId: null,
          target,
          honourOrder: option.order,
          intent: "act",
          score: scoreCandidate({
            state: placedState,
            actor: placedActor,
            origin,
            destination: destination.at,
            moveCost: destination.cost,
            exposure,
            intent: "act",
            forecast: wholeFieldForecast(placedState, placedActor, option.spec, options),
            breaches,
            weights,
            evaluation: evaluateAbility(placedState, option.spec, forecast),
            elanPenalty: 0,
            chargeTime: option.spec.chargeTime,
          }),
        });
        continue;
      }

      for (const target of targetSelections(placedState, placedActor, option.spec)) {
        const forecast = forecastAbility(
          placedState,
          placedActor,
          option.spec,
          target,
          options.forecast,
        );
        if (!forecast.ok || forecast.targets.length === 0) continue;
        consider({
          unitId: actor.id,
          destination: destination.at,
          moveCost: destination.cost,
          abilityId: null,
          target,
          honourOrder: option.order,
          intent: "act",
          score: scoreCandidate({
            state: placedState,
            actor: placedActor,
            origin,
            destination: destination.at,
            moveCost: destination.cost,
            exposure,
            intent: "act",
            forecast,
            breaches,
            weights,
            evaluation: evaluateAbility(placedState, option.spec, forecast),
            elanPenalty: 0,
            chargeTime: option.spec.chargeTime,
          }),
        });
      }
    }

    // A pure advance: evaluate the ground without an order, so a soldier with
    // no shot still closes on the enemy (or avoids an exposed field). A march
    // alone can still breach a "no movement" order, so it is judged too.
    if (!state.hasMovedThisTurn && destination.cost > 0) {
      const breaches = articleBreaches(orders, articleSubjectForCandidate(placedActor, null, true));
      if (commissioned || breaches.length === 0) {
        consider({
          unitId: actor.id,
          destination: destination.at,
          moveCost: destination.cost,
          abilityId: null,
          target: null,
          honourOrder: null,
          intent: "advance",
          score: scoreCandidate({
            state: placedState,
            actor: placedActor,
            origin,
            destination: destination.at,
            moveCost: destination.cost,
            exposure,
            intent: "advance",
            forecast: null,
            breaches,
            weights,
            evaluation: null,
            elanPenalty: 0,
            chargeTime: 0,
          }),
        });
      }
    }
  }

  // Brace in place — the fallback when no attack presents itself. Standing on
  // the spot and doing nothing can never breach an Article, so it is always
  // available to an uncommissioned soldier.
  consider({
    unitId: actor.id,
    destination: origin,
    moveCost: 0,
    abilityId: null,
    target: null,
    honourOrder: null,
    intent: "hold",
    score: scoreCandidate({
      state,
      actor,
      origin,
      destination: origin,
      moveCost: 0,
      exposure: exposureAt(state, actor, origin, options),
      intent: "hold",
      forecast: null,
      breaches: [],
      weights,
      evaluation: null,
      elanPenalty: 0,
      chargeTime: 0,
    }),
  });

  // `selectCandidate` keeps the first candidate on a tie and clamps an
  // out-of-range `rank`. The hold candidate above is always considered, so the
  // fallback exists only to satisfy the type checker.
  let winner = selectCandidate(candidates, options.rank);
  if (winner === null) {
    winner = {
      unitId: actor.id,
      destination: origin,
      moveCost: 0,
      abilityId: null,
      target: null,
      honourOrder: null,
      intent: "wait",
      score: scoreCandidate({
        state,
        actor,
        origin,
        destination: origin,
        moveCost: 0,
        exposure: 0,
        intent: "wait",
        forecast: null,
        breaches: [],
        weights,
        evaluation: null,
        elanPenalty: 0,
        chargeTime: 0,
      }),
    };
  }

  const commands = ensureLegal(state, actor.id, commandsFor(state, actor, winner));

  return {
    unitId: actor.id,
    commands,
    destination: { x: winner.destination.x, y: winner.destination.y },
    moveCost: winner.moveCost,
    abilityId: winner.abilityId,
    target: winner.target,
    intent: winner.intent,
    score: winner.score,
    breaches: winner.score.breaches,
    considered: candidates.length,
  };
}

/**
 * The single next order for a soldier: the **first** command of its
 * {@link chooseTurn} plan. Because a turn's commands are `[move, act]`, the
 * first command is always legal in the current state, which makes this a safe
 * one-step-at-a-time API for a controller loop:
 *
 * ```ts
 * let battle = state;
 * while (battle.phase === "active") {
 *   const command = chooseCommand(battle, battle.currentActorId!);
 *   battle = step(battle, command).state;
 * }
 * ```
 *
 * Use {@link chooseTurn} when the whole plan (and its reasoning) is wanted.
 */
export function chooseCommand(
  state: BattleState,
  unitId: UnitId,
  options: UtilityOptions = {},
): Command {
  const plan = chooseTurn(state, unitId, options);
  return plan.commands[0] ?? { kind: "wait", unitId };
}
