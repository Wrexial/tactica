/**
 * The Articles of War, enforced in a live battle (T174).
 *
 * FFTA sends a Judge to every engagement and the retheme puts a **Provost
 * Marshal** on the field (`src/engine/provost.ts`). The rules for *what* a
 * breach is (`./rules/articles.ts`, T056), *how* it escalates (T057) and *what*
 * a Red Card does (T058) were all written and tested — but nothing in the battle
 * loop ever asked them, so `articleBroken`, `reprimandIssued` and
 * `courtMartialIssued` were authored events that never fired. This module is
 * the missing question.
 *
 * ```text
 *   judgeResolution(state, actor, spec, target, events) ──► BattleState
 *        │
 *        ├─ articleSubjectOfAction(spec, actor)  ──► the facts the posting judges
 *        ├─ detectArticles(orders.articles)      ──► broken[] and commended[]
 *        ├─ issueCard(ProvostContext, …)         ──► articleBroken + a card
 *        └─ the record is written back           ──► state.rules.reprimands
 * ```
 *
 * ## When it runs
 *
 * At **resolution**, not declaration (T056: "Actions are checked against active
 * Articles at resolution time"). A charged action that has not landed yet has
 * not been performed, and its caster may still be knocked out or its target may
 * still walk off the tile (peer lesson L4) — so judging it early would punish a
 * wind-up that never happened.
 *
 * ## What it does not own
 *
 * - **Generation** — the day's posting is campaign data (`dailyArticlesFor`,
 *   T055) and rides into the battle in `BattleRules.orders` (T172/T173).
 * - **Commendation** — a commended Article pays **Honour** through the T060
 *   economy, which is the Honour task's job (T175); this module detects the
 *   commendation and hands it on, so detection lives in exactly one place.
 * - **Whose Orders Tempo turn it is** — the Provost acts out of band, exactly as
 *   FFTA's Judge does; the battle layer decides *when* to ask.
 *
 * ## Contracts (`agents.md` §2, §7, §9)
 *
 * - **Pure & deterministic** — no DOM, no I/O, no `Math.random`, no `Date`. The
 *   same state, action and posting always produce the same ruling, so a replay
 *   draws the same cards.
 * - **State in, state out** — a new {@link BattleState} is returned (structural
 *   sharing is fine); the input is never mutated.
 * - **Data-driven** — no Article, post or ability id is special-cased here. The
 *   posting arrives as data and the matchers do the work.
 * - **Safe when absent** — an empty posting, a lawless No-Man's Land or a field
 *   with no marshal on it all yield an unchanged state and no events, so a
 *   sandbox battle is judged by nobody and behaves exactly as it did before.
 *
 * Reference: `docs/wiki/pages/Law_system_(Tactics_Advance).md` (cards, the
 * Judge's duties) and `docs/wiki/pages/Judge_(Tactics_Advance).md`. Fiction:
 * `docs/NAPOLEONIC_MAPPING.md` §1, §9.
 */

import type { ArticleDef } from "../../data/schema";
import type { BattleRules, BattleState } from "../battle";
import type { BattleEvent } from "../events";
import type { UnitId } from "../ids";
import { findProvost, issueCard, type ProvostContext } from "../provost";
import {
  articleSubjectOfAction,
  detectArticles,
  type ArticleActionView,
  type ArticleDetection,
  type ArticleEffectView,
  type ArticleMatch,
  type Commissions,
} from "../rules/articles";
import { honourEventFor, type HonourChangeResult } from "../rules/honour";
import { resolveFieldHonour } from "../rules/noMansLand";
import { isOutOfAction, type Unit } from "../unit";
import type { AbilityEffect, AbilitySpec } from "./ability";

/* --------------------------------------------------------------------------
 * Reading an action as the Articles see it
 * ------------------------------------------------------------------------ */

/**
 * Project an executable action into the {@link ArticleActionView} the posting
 * judges.
 *
 * The facts an Article keys on are the ability's own id, the elements and
 * inflicted conditions of its effects, the weapon family it strikes with and the
 * acting soldier's post. The executor's `AbilitySpec` carries the first three
 * and the actor carries the last, so this is a pure read — no engine state is
 * consulted beyond the soldier standing in it.
 *
 * Note that a **default** single Steel blow (an action authored with no
 * effects, `executableSpec` in `./resolve.ts`) contributes no element, so it can
 * still break an Article keyed on the action id, the post or the weapon family,
 * which is exactly right: "no canister fire" bites on the action, not on an
 * element the content never authored.
 */
export function articleViewOfAction(actor: Unit, spec: AbilitySpec): ArticleActionView {
  const effects: ArticleEffectView[] = [];
  for (const effect of spec.effects) {
    const view = articleEffectViewOf(effect);
    if (view !== undefined) effects.push(view);
  }
  return {
    id: spec.id,
    ...(actor.postId === undefined ? {} : { postId: actor.postId }),
    ...(effects.length === 0 ? {} : { effects }),
  };
}

/** The element/condition facts one effect exposes, or `undefined` for none. */
function articleEffectViewOf(effect: AbilityEffect): ArticleEffectView | undefined {
  switch (effect.kind) {
    case "steel":
    case "powder":
    case "weapon": {
      const inflicts = effect.inflicts ?? [];
      if (effect.element === undefined && inflicts.length === 0) return undefined;
      return {
        ...(effect.element === undefined ? {} : { element: effect.element }),
        ...(inflicts.length === 0 ? {} : { inflicts: inflicts.map((id) => String(id)) }),
      };
    }
    case "condition":
      return { inflicts: [String(effect.conditionId)] };
    default:
      return undefined;
  }
}

/**
 * One soldier's record at the moment of judgement: the Reprimands the battle
 * state says they already carry. A Commission (T059) is folded in later by
 * `issueCard`, so this stays the raw record.
 */
export function reprimandsOf(rules: BattleRules, unitId: UnitId): number {
  const entry = rules.reprimands.find((held) => held.unitId === unitId);
  return entry?.reprimands ?? 0;
}

/* --------------------------------------------------------------------------
 * The ruling
 * ------------------------------------------------------------------------ */

/** What judging one resolved action produced. */
export interface ArticleRuling {
  /** The battle after the ruling (the input, unchanged, when nothing happened). */
  readonly state: BattleState;
  /** Ordered events: `articleBroken`, the card, any removal and its battle end. */
  readonly events: readonly BattleEvent[];
  /** The full verdict of the posting against the action. */
  readonly detection: ArticleDetection;
  /** The forbidding Article that drew a card, when one did. */
  readonly brokenBy?: ArticleMatch;
  /** The commended Articles the action earned (T175 pays their Honour). */
  readonly commended: readonly ArticleMatch[];
  /** `true` when a Red Card removed the offender from the field. */
  readonly removed: boolean;
  /** `true` when the battle finished because the company commander was removed. */
  readonly finished: boolean;
  /** The Honour the action earned for the actor, when any (T175). */
  readonly honour?: HonourChangeResult;
}

const EMPTY_DETECTION: ArticleDetection = {
  facts: [],
  broken: [],
  commended: [],
  unlawful: false,
};

/**
 * Judge one **resolved** action against the Articles in force and enforce the
 * verdict.
 *
 * Steps, in order:
 * 1. **Detect** — project the action into the facts the posting reads and ask
 *    `detectArticles` which forbidding Articles it broke and which commended
 *    ones it earned (one action can do both).
 * 2. **Rule** — hand the first breach to the Provost Marshal (`issueCard`), which
 *    escalates it (Reprimand → Court-Martial), folds in any Commission shield,
 *    and emits `articleBroken` plus the card.
 * 3. **Record** — write the offender's new Reprimand count back into the battle
 *    state, so a second offence on the same day escalates.
 * 4. **Enforce** — a Red Card removes the offender (`unitRemoved`), and a
 *    commander's removal ends the action in defeat (`battleEnded`).
 *
 * This runs at **resolution** (T056), so a charged action is judged when it
 * actually lands. A lawless No-Man's Land, an empty posting or a field with no
 * marshal all short-circuit to the input state with no events.
 *
 * ```ts
 * const ruling = judgeResolution(state, actor, spec, events);
 * state = ruling.state;   // events already holds articleBroken / reprimandIssued
 * ```
 */
export function judgeResolution(
  state: BattleState,
  actor: Unit,
  spec: AbilitySpec,
  events: BattleEvent[],
  koIds: readonly UnitId[] = [],
): ArticleRuling {
  const rules = state.rules;
  const orders = rules.orders;

  // No posting + a lawless field is the ordinary sandbox: nobody judges. A
  // legal knockout still banks Honour on ordinary ground (T175), but a lawless
  // No-Man's Land awards none (mapping §9), so the field gate decides.
  if (orders.lawless || orders.articles.length === 0) {
    const honoured = awardFieldHonour(state, actor, EMPTY_DETECTION, koIds, events);
    return {
      state: honoured.state,
      events: [],
      detection: EMPTY_DETECTION,
      commended: [],
      removed: false,
      finished: false,
      ...(honoured.change === undefined ? {} : { honour: honoured.change }),
    };
  }
  // A downed caster's action is judged by nobody: the wind-up whiffed.
  if (isOutOfAction(actor)) {
    return {
      state,
      events: [],
      detection: EMPTY_DETECTION,
      commended: [],
      removed: false,
      finished: false,
    };
  }

  const subject = articleSubjectOfAction(articleViewOfAction(actor, spec));
  const detection = detectArticles(orders.articles, subject);
  if (!detection.unlawful) {
    // A lawful action: no card, and the Honour it earned (a legal KO and/or a
    // commended act, never both — FFTA does not stack) is banked here (T175).
    const honoured = awardFieldHonour(state, actor, detection, koIds, events);
    return {
      state: honoured.state,
      events: [],
      detection,
      commended: detection.commended,
      removed: false,
      finished: false,
      ...(honoured.change === undefined ? {} : { honour: honoured.change }),
    };
  }

  const breach = detection.broken[0];
  if (breach === undefined) {
    return {
      state,
      events: [],
      detection,
      commended: detection.commended,
      removed: false,
      finished: false,
    };
  }

  const tick = state.tempo.tick;
  const context: ProvostContext = {
    field: rules.field,
    units: state.units,
    map: state.map,
    tick,
    ...(rules.commanderId === undefined ? {} : { commanderId: rules.commanderId }),
    ...(rules.commissions.length === 0 ? {} : { commissions: rules.commissions as Commissions }),
  };

  const ruling = issueCard(context, {
    unitId: actor.id,
    article: breach.article as ArticleDef,
    record: { reprimands: reprimandsOf(rules, actor.id) },
  });

  if (!ruling.ok) {
    return {
      state,
      events: [],
      detection,
      brokenBy: breach,
      commended: detection.commended,
      removed: false,
      finished: false,
    };
  }

  // The Provost emits the card + any removal; the caller wants them in the
  // resolution's event list, in order.
  events.push(...ruling.events);

  let working = state;
  if (ruling.reprimands !== undefined) {
    working = {
      ...working,
      rules: {
        ...working.rules,
        reprimands: withReprimands(working.rules.reprimands, actor.id, ruling.reprimands),
      },
    };
  }
  if (ruling.units !== state.units) {
    working = { ...working, units: ruling.units };
  }
  if (ruling.finished && ruling.outcome !== null) {
    working = { ...working, phase: "finished", outcome: ruling.outcome };
  }

  return {
    state: working,
    events: ruling.events,
    detection,
    brokenBy: breach,
    commended: detection.commended,
    removed: ruling.removed !== undefined,
    finished: ruling.finished,
  };
}

/**
 * Bank the Honour one resolved action earned for its actor (T175), through the
 * **field-aware** resolver so a No-Man's Land awards nothing by construction
 * (`resolveFieldHonour`, T065) rather than by a branch here.
 *
 * The award itself is the T060 economy's: a **legal knockout** (`koIds` is
 * non-empty and the action broke no Article) or a **commended act** (the posting
 * matched the action and said so), never both, clamped at `HONOUR_MAX`. `events`
 * receives the `honourChanged`/`commended` pair only when points actually
 * entered the pool, so an award at the cap stays silent.
 *
 * Returns the state with the actor's pool updated (or the input state when
 * nothing was earned, keeping the object identity a caller can cheaply detect),
 * plus the change record for a caller that wants the amount.
 */
function awardFieldHonour(
  state: BattleState,
  actor: Unit,
  detection: ArticleDetection,
  koIds: readonly UnitId[],
  events: BattleEvent[],
): { readonly state: BattleState; readonly change?: HonourChangeResult } {
  // Honour follows the **actor**, not the fall: `koIds` only says the action
  // knocked somebody down, and a legal KO is credited to the soldier that
  // scored it (T175).
  const awardEvent = honourEventFor(detection, koIds.length > 0);
  const change = resolveFieldHonour(actor, state.rules.field, awardEvent, state.tempo.tick);
  if (change.amount <= 0) return { state };

  events.push(...change.events);
  return {
    state: {
      ...state,
      units: state.units.map((unit) => (unit.id === change.unit.id ? change.unit : unit)),
    },
    change,
  };
}

/**
 * Return `records` with `unitId`'s Reprimand count set to `count`. A count of
 * zero drops the entry entirely, so a clean record never occupies the list;
 * order is otherwise preserved (deployment order), which keeps the value
 * canonical for hashing.
 */
export function withReprimands(
  records: BattleRules["reprimands"],
  unitId: UnitId,
  count: number,
): BattleRules["reprimands"] {
  const filtered = records.filter((held) => held.unitId !== unitId);
  if (count <= 0) return filtered;
  return [...filtered, { unitId, reprimands: count }];
}

/** Whether any soldier on the field is a Provost Marshal, i.e. anyone can rule. */
export function hasMarshal(state: BattleState): boolean {
  return !state.rules.field.lawless && findProvost(state.units) !== undefined;
}
