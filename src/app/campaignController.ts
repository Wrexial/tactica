/**
 * Campaign controller (T121) — the glue that turns the pure campaign reducer
 * (T120) and the contract-to-battle deployment (T118) into one **playable
 * loop**: take a contract at the Officers' Mess, fight its battle on the Field
 * with the enemy driven by the AI runner (T119), settle the result back into
 * the campaign, advance the day and autosave.
 *
 * ```
 *   Officers' Mess  accept(contractId)
 *        │
 *        ├─ T120 acceptContract ── fee paid, posting marked, history appended
 *        ├─ T118 buildBattleFromContract(seed, company, contract, map)
 *        └─ T119 runAiUntilPlayer ── enemy phase until the company's turn
 *        ▼
 *   Field (BattleController)   player commits orders → engine `step`
 *        │  after every order: enemy AI runs; when the battle freezes…
 *        ▼
 *   T120 applyBattleOutcome ── rewards / casualties / ledger
 *   T120 advanceCampaignDay ── the calendar turns (Articles rotate)
 *   SaveStore autosave (T102) ── the rolling restore point
 *        ▼
 *   CampaignResult ── the summary the Field shows the player
 * ```
 *
 * ## Where this sits
 *
 * `agents.md` §7 makes a battle `seed + setup + command log` and the campaign a
 * {@link CampaignSave} plus an ordered list of actions. T120 already applies
 * those actions purely; T118/T119 already assemble and drive a single battle.
 * This module is the **controller seam** the Field report named missing: it
 * owns the working {@link CampaignSave} plus the active {@link BattleState},
 * and it is the only place that may stitch those pieces together. It stays
 * framework-free and deterministic (`agents.md` §2): no DOM, no `Math.random`,
 * no clock. The React shell (`src/ui/App.tsx`) holds a {@link CampaignState}
 * value and calls these functions; it never re-implements the loop.
 *
 * ## Contract (`agents.md` §2, §3, §7, §9)
 *
 * - **Pure value transformations** — every function returns a new
 *   {@link CampaignState}; the input is never mutated.
 * - **AI through the front door** — the enemy phase is committed through the
 *   same `step` path the player uses (`src/app/battleRunner.ts`), so a
 *   campaign action is as replayable as a hand-played one.
 * - **Data-driven** — which contract posts which board is content
 *   (`src/data/contracts`, `src/data/maps`); the seed is derived from the save
 *   so the same campaign always fights the same battle. The **posting** is too:
 *   the day's Articles (`dailyArticlesFor`) ride into the battle with the
 *   company, so a campaign action is fought under the law of its day (T173).
 * - **Fail loud, fail early** — an unauthored contract or a combat contract
 *   with no board throws rather than fielding a half-empty action.
 *
 * The demonstration campaign is authored fiction (mapping §14 D6): the
 * Greycoats, a multinational free company, day 12 at Sainte-Colombe. It is
 * seeded and fixed so the e2e suite and manual play see the same company.
 */

import { getContract, isContractKey } from "../data/contracts";

import type { EquipSlot, PowerKey } from "../data/schema";

import { createCalendar } from "../engine/calendar";
import {
  createCampaignMap,
  huntTreasure,
  isHunted,
  placeMarker,
  placementAt,
  placementBlockers,
  travelCompany,
  type CampaignMarker,
  type CampaignMarkerInit,
} from "../engine/campaignMap";
import {
  awardCommission,
  commissionBlockers,
  createCompany,
  withRosterMember,
  type Company,
  type CommissionBlocker,
  type RosterMemberInit,
} from "../engine/company";
import { addToInventory } from "../engine/depot";
import {
  buyKit,
  canBuy,
  canSell,
  createDepotInventory,
  sellKit,
  type Depot as CampaignDepot,
} from "../engine/depot";
import { coord, type Coord } from "../engine/grid";
import {
  asAbilityId,
  asCompanyId,
  asEquipmentId,
  asMapTokenId,
  asPostId,
  asRegionId,
  asUnitId,
  type ContractId,
  type EquipmentId,
  type RegionId,
  type UnitId,
} from "../engine/ids";
import { isEquipmentKey } from "../data/equipment";
import { createPostAssignment, derivePostStats } from "../engine/progression/posts";
import type { Seed } from "../engine/rng";
import { createUnit } from "../engine/unit";

import { createCampaignProgress, createCampaignSave, type CampaignSave } from "../persist/campaign";

import { DEFAULT_CONTROL_POLICY, autoBattleAllies, isAiControlled } from "./autoBattle";
import { createBattleController, type BattleController } from "./battleController";
import { AGGRESSIVE_FIELD_AI, runAiUntilPlayer } from "./battleRunner";
import {
  battleMapFor,
  buildBattleFromContract,
  commanderFor,
  isCombatContract,
} from "./battleSetup";
import { dailyArticlesFor } from "./campaign";
import {
  acceptContract,
  advanceCampaignDay,
  campaignChapter,
  applyBattleOutcome,
  battleReportFromState,
  contractAcceptanceBlockers,
  isInRegion,
} from "./campaign";
import { asContractId } from "../engine/ids";
import { contractsForChapter } from "../data/contracts";
import type { ContractDef } from "../data/schema";
import { findUnit, type BattleState } from "../engine/battle";
import { commanderKoEndsCampaign, resolveAftermath } from "../engine/rules/noMansLand";
import type { BattleEvent, BattleOutcome } from "../engine/events";

/* --------------------------------------------------------------------------
 * The deterministic demonstration campaign
 * ------------------------------------------------------------------------ */

/** Root seed of the authored demo campaign; every battle derives from it. */
export const DEMO_CAMPAIGN_SEED = "campaign-1815";

/** Campaign day the demonstration opens on. */
export const DEMO_CAMPAIGN_DAY = 12;

/**
 * Level of the demonstration company. The campaign's growth tables give a
 * level-4 free company a Speed of 4–5 against the regulars' 30–50, so the
 * enemy would finish a short objective before the player ever acted. The demo
 * company is fielded as veterans so the player actually takes a turn and the
 * short objective cannot soft-lock on a downed soldier (a Phase 14 balance
 * pass owns the real curve).
 */
/**
 * Level the campaign opens at (T208).
 *
 * The company is a **newly raised detachment** on day 12, not the veterans the
 * T152 balance work needed: the level curve only means anything if the company
 * starts at the bottom of it. The authored contracts pay Experience enough to
 * carry it to FFTA's own cap (50) across chapters 1–9 — see D38 in
 * `docs/BALANCE.md` for the measured table.
 */
export const DEMO_COMPANY_LEVEL = 2;

/**
 * Level the company should reach by the last chapter (T208).
 *
 * The **measured** arrival, not an aspiration: chapters 1–9 field 31 postings
 * paying 1,296 Experience between them, which is twelve levels from the opening
 * two at FFTA's 100 XP per level. Reaching FFTA's cap of 50 would need every
 * reward multiplied by four, turning a contract into a jump of two levels — a
 * curve with no shape, and a company that outruns its own garrison. `D38` in
 * `docs/BALANCE.md` records the table; this constant exists so a rebalance has one
 * place to change and the test can pin the arrival.
 */
export const CAMPAIGN_TARGET_LEVEL = 14;

/** One authored soldier of the demonstration company. */
interface DemoRecruit {
  readonly id: string;
  readonly name: string;
  readonly power: PowerKey;
  readonly postId: string;
  /** The mastered post whose skillset this soldier also commands (T051). */
  readonly attachedPostId?: string;
  /**
   * Abilities already learned from Drill (T048). The Greycoats are veterans by
   * day 12, so the senior soldiers have trained kit behind them — which is what
   * the barracks screen reads (T194).
   */
  readonly learned?: readonly {
    readonly abilityId: string;
    readonly drill: number;
    readonly mastered?: boolean;
  }[];
  readonly equipment: Partial<Record<EquipSlot, string>>;
}

/** The five Greycoats, matching the Officers' Mess demonstration board. */
const DEMO_RECRUITS: readonly DemoRecruit[] = [
  {
    id: "unit-aubry",
    name: "Sgt. Aubry",
    power: "france",
    postId: "fusilier",
    // A newly raised sergeant: his musket is teaching Volley Fire and nothing is
    // mastered yet, so the barracks shows a soldier at the start of his arc
    // (T208) rather than one who has already finished it.
    equipment: { weapon: "charleville-musket", armour: "line-uniform" },
    learned: [{ abilityId: "volley-fire", drill: 40 }],
  },
  {
    id: "unit-bouvet",
    name: "Cpl. Bouvet",
    power: "france",
    postId: "fusilier",
    equipment: { weapon: "charleville-musket", armour: "line-uniform" },
  },
  {
    id: "unit-okafor",
    name: "Pte. Okafor",
    power: "britain",
    postId: "forager",
    equipment: { weapon: "land-pattern-musket", accessory: "water-canteen" },
  },
];

/**
 * The soldiers the company can **recruit** as the war grows (T208). They are
 * authored here so the recruiting office has names to offer; the opening roster
 * above is deliberately only three, so the rest are earned.
 */
export const DEMO_RESERVES: readonly DemoRecruit[] = [
  {
    id: "unit-voss",
    name: "Lt. Voss",
    power: "austria",
    postId: "scout",
    equipment: { weapon: "light-carbine", accessory: "spyglass" },
  },
  {
    id: "unit-duret",
    name: "Cpl. Duret",
    power: "france",
    postId: "chasseur",
    equipment: { weapon: "light-carbine", accessory: "powder-flask" },
  },
];

/** Build one roster member through the authored factories. */
function makeDemoMember(spec: DemoRecruit, level: number) {
  const assignment = createPostAssignment({
    primaryPostId: asPostId(spec.postId),
    power: spec.power,
    ...(spec.attachedPostId === undefined ? {} : { attachedPostId: asPostId(spec.attachedPostId) }),
  });
  const equipment = Object.fromEntries(
    Object.entries(spec.equipment).map(([slot, id]) => [slot, asEquipmentId(id as string)]),
  ) as Partial<Record<EquipSlot, EquipmentId>>;
  const unit = createUnit({
    id: asUnitId(spec.id),
    name: spec.name,
    power: spec.power,
    postId: asPostId(spec.postId),
    level,
    at: coord(0, 0),
    stats: derivePostStats({ level, assignment }),
    equipment,
    ...(spec.learned === undefined
      ? {}
      : {
          abilities: spec.learned.map((entry) => ({
            abilityId: asAbilityId(entry.abilityId),
            drill: entry.drill,
            mastered: entry.mastered === true,
          })),
        }),
  });
  return { unit, assignment };
}

/**
 * The multinational free company the demonstration opens with: five soldiers
 * spanning France, Britain and Austria, enough to post the ungated skirmishes
 * while still failing the item/post gates the Mess is meant to show.
 */
export function createDemoCompany(level = DEMO_COMPANY_LEVEL): Company {
  return createCompany({
    id: asCompanyId("company-greycoats"),
    name: "The Greycoats",
    crowns: 900,
    honours: 3,
    theatre: { day: DEMO_CAMPAIGN_DAY, regionId: asRegionId("sainte-colombe") },
    roster: DEMO_RECRUITS.map((spec) => makeDemoMember(spec, level)),
  });
}

/**
 * The deterministic demonstration {@link CampaignSave} the app opens with: The
 * Greycoats on day 12 at Sainte-Colombe, a small Theatre map and no active
 * posting. Fixed seed, day and roster, so every reload and test is identical.
 */
/**
 * The theatre the demonstration campaign opens on: one placed region for each
 * place the authored contracts are posted in (T204), so the company can march to
 * any of them and the Mess can show where the work is.
 */
const DEMO_THEATRE: readonly CampaignMarkerInit[] = [
  {
    id: asMapTokenId("start"),
    name: "Sainte-Colombe",
    terrain: "bridge",
    regionId: asRegionId("sainte-colombe"),
  },
  {
    id: asMapTokenId("blackwood"),
    name: "The Blackwood",
    terrain: "wood",
    regionId: asRegionId("blackwood"),
  },
  {
    id: asMapTokenId("crossroads"),
    name: "The Crossroads",
    terrain: "road",
    regionId: asRegionId("crossroads"),
  },
  {
    id: asMapTokenId("highlands"),
    name: "The Highlands",
    terrain: "hill",
    regionId: asRegionId("the-highlands"),
  },
];

export function createDemoCampaign(): CampaignSave {
  const company = createDemoCompany();
  // T204/T206 — the opening map carries the whole theatre, not just the starting
  // bridge: a contract is fought where it is posted, so the company has to be
  // able to march to every region the authored contracts name.
  const map = createCampaignMap({
    width: 4,
    height: 4,
    placements: DEMO_THEATRE.map((entry, index) => ({
      slot: coord(index % 4, Math.floor(index / 4)),
      marker: entry,
    })),
  });

  return createCampaignSave({
    seed: DEMO_CAMPAIGN_SEED,
    company,
    map,
    calendar: createCalendar({
      seed: DEMO_CAMPAIGN_SEED,
      day: DEMO_CAMPAIGN_DAY,
      regionId: asRegionId("sainte-colombe"),
    }),
    inventory: createDepotInventory(),
    progress: createCampaignProgress(),
    history: [],
  });
}

/* --------------------------------------------------------------------------
 * Controller state
 * ------------------------------------------------------------------------ */

/**
 * The summary of one finished campaign action, held after the reducer has been
 * applied so the Field can show the player what happened. It is a plain,
 * serialisable value — the UI only reads it.
 */
export interface CampaignResult {
  readonly contractId: ContractId;
  readonly contractName: string;
  /** How the action finished, from the company's point of view (T031). */
  readonly outcome: BattleOutcome;
  /** `true` when the company won (rewards were paid). */
  readonly victory: boolean;
  readonly dayBefore: number;
  readonly dayAfter: number;
  readonly crownsBefore: number;
  readonly crownsAfter: number;
  readonly honoursBefore: number;
  readonly honoursAfter: number;
  /**
   * Soldiers struck from the roster for good (T179): everyone still out of
   * action when a **No-Man's Land** action ended. Ordinary ground loses nobody —
   * the Judges protect the fallen (T065).
   */
  readonly lostIds: readonly UnitId[];
  /**
   * `true` when the company commander fell on lawless ground (T179). There is no
   * revive window and no further order: the campaign run is over (mapping §9).
   */
  readonly campaignOver: boolean;
}

/**
 * The working campaign plus the battle it is currently fighting. Held by the
 * React shell as one immutable value; every transition below returns a new one.
 */
export interface CampaignState {
  /** The working campaign save (roster, map, calendar, ledger, history). */
  readonly save: CampaignSave;
  /** The contract the detachment is fighting, or `null` when no battle is live. */
  readonly contractId: ContractId | null;
  /** The active battle, or `null` when the company is in camp. */
  readonly battle: BattleState | null;
  /** The last finished action's summary, or `null` while none is shown. */
  readonly result: CampaignResult | null;
}

/** What one controller step produced: the new state and its engine events. */
export interface CampaignUpdate {
  readonly state: CampaignState;
  /** The battle after the step, or `null` when the action has settled. */
  readonly battle: BattleState | null;
  /** Events emitted by the step, in resolution order (for the renderer). */
  readonly events: readonly BattleEvent[];
}

/**
 * Start a **fresh campaign** from the authored opening (T200/T202).
 *
 * The build used to invent one on every page load, which meant a refresh threw
 * the war away and a "new game" was a private browsing window. This is the one
 * place a new campaign begins, so the shell can start one deliberately — on a
 * first run, from the camp's Saves screen, or to restart a concluded war.
 */
export function createNewCampaign(): CampaignState {
  return createCampaignState(createDemoCampaign());
}

/**
 * Resume the campaign a save holds (T200/T201): the working save, plus the live
 * battle its accepted contract implies.
 *
 * A save's **contract ledger** is the only durable record of an action in
 * flight — a `BattleState` is not serialised into the campaign payload — so a
 * restored save with an active posting redeploys that contract's battle
 * deterministically from the save's own seed. A save with no active posting gets
 * no battle, and the Field shows its briefing.
 *
 * Pure: the save is read, never mutated.
 */
export function resumeCampaign(save: CampaignSave): CampaignState {
  const base = createCampaignState(save);
  const contractId = save.progress.activeContractId;
  if (contractId === null) return base;
  if (!isContractKey(contractId)) return base;

  const contract = requireContract(contractId);
  if (!isCombatContract(contract)) return base;
  const map = battleMapFor(contract);
  if (map === null) return base;

  const battle = buildBattleFromContract(
    battleSeedFor(save, contractId),
    save.company,
    contract,
    map,
    {
      articles: dailyArticlesFor(save).articles,
      commanderId: commanderFor(save.company, map),
      commissions: save.company.commissions,
    },
  );
  return { ...base, contractId, battle };
}

/**
 * Restore a campaign from a save the player chose (T201).
 *
 * A restore is not just a new ledger: the Field has to follow, or the player
 * keeps commanding the **previous** campaign's battle. This composes
 * {@link resumeCampaign}, so the restored save's own accepted contract (if any)
 * is redeployed and a save with no action in flight shows its briefing.
 *
 * The result is the complete {@link CampaignState} the shell should show; the
 * caller still owns resetting the renderer (a fresh canvas epoch) because that is
 * a presentation concern, not a simulation one.
 */
export function restoreCampaign(save: CampaignSave): CampaignState {
  return resumeCampaign(save);
}

/**
 * Whether the **first run** tutorial should be offered (T210): a campaign whose
 * player has not met the Drill Square yet.
 */
export function needsFirstRunTutorial(state: CampaignState): boolean {
  return !state.save.progress.tutorialSeen;
}

/**
 * The first **combat** contract the company can post (T208/T210), in board order.
 *
 * The opening war is deliberately small, and a dispatch (a detachment) resolves
 * without a board — so a first run that offered the tutorial on a dispatch would
 * have nothing to teach it over. This is the contract the campaign should put in
 * the player's hand first.
 */
export function openingContract(state: CampaignState): ContractDef | null {
  const save = state.save;
  for (const contract of contractsForChapter(campaignChapter(save))) {
    if (!isCombatContract(contract)) continue;
    if (!isInRegion(save, contract)) continue;
    if (contractAcceptanceBlockers(save, asContractId(contract.id)).length > 0) continue;
    return contract;
  }
  return null;
}

/**
 * Record that the first-run tutorial has been seen (T210), so it is never offered
 * twice. Pure: a new {@link CampaignState} is returned.
 */
export function markFirstRunTutorialSeen(state: CampaignState): CampaignState {
  if (state.save.progress.tutorialSeen) return state;
  return {
    ...state,
    save: {
      ...state.save,
      progress: createCampaignProgress({
        chapter: state.save.progress.chapter,
        activeContractId: state.save.progress.activeContractId,
        completedContractIds: state.save.progress.completedContractIds,
        tutorialSeen: true,
      }),
    },
  };
}

/** A campaign with no battle in progress. */
export function createCampaignState(save: CampaignSave): CampaignState {
  return { save, contractId: null, battle: null, result: null };
}

/* --------------------------------------------------------------------------
 * Seeding
 * ------------------------------------------------------------------------ */

/** The authored contract for `contractId`, or a loud error when unauthored. */
function requireContract(contractId: ContractId) {
  if (!isContractKey(contractId)) {
    throw new RangeError(`unknown contract: ${String(contractId)}`);
  }
  return getContract(contractId);
}

/**
 * The seed a contract's battle is fought under: derived from the campaign's
 * root seed, the contract id and the current day. Deterministic — the same
 * campaign, posting and day always yields the same battle (T118) — while still
 * giving each posting/day its own field.
 */
export function battleSeedFor(save: CampaignSave, contractId: ContractId): Seed {
  return `${String(save.seed)}:${contractId}:${save.calendar.day}`;
}

/* --------------------------------------------------------------------------
 * Accepting a contract & opening the field
 * ------------------------------------------------------------------------ */

/**
 * Take a postable **combat** contract and open its battle on the Field.
 *
 * 1. The T120 reducer accepts the contract (fee paid, posting marked, history
 *    appended).
 * 2. If it fields a detachment (`isCombatContract` and it posts a board), the
 *    battle is assembled by `buildBattleFromContract` and the enemy phase is
 *    resolved until the company's first turn (or the objective is already met).
 * 3. A non-combat contract (a Detachment) is accepted but leaves the company in
 *    camp — it resolves without a board.
 *
 * Pure: the input state is never mutated.
 *
 * @throws RangeError when the contract cannot be accepted (unknown, already
 *   active, unaffordable) or the board cannot be assembled.
 */
export function startCampaignBattle(state: CampaignState, contractId: ContractId): CampaignState {
  const contract = requireContract(contractId);
  const save = acceptContract(state.save, contractId);

  const map = isCombatContract(contract) ? battleMapFor(contract) : null;
  if (map === null) {
    return { save, contractId: null, battle: null, result: null };
  }

  const battle = buildBattleFromContract(
    battleSeedFor(save, contractId),
    save.company,
    contract,
    map,
    {
      articles: dailyArticlesFor(save).articles,
      commanderId: commanderFor(save.company, map),
      // T183 — the company's Commissions ride into the action, so the Provost
      // honours them (T174 reads `rules.commissions`).
      commissions: save.company.commissions,
    },
  );
  const opened: CampaignState = { save, contractId, battle, result: null };
  return advanceCampaignBattle(opened).state;
}

/* --------------------------------------------------------------------------
 * Driving the battle
 * ------------------------------------------------------------------------ */

/** Whether `battle` is waiting on an AI-controlled soldier. */
function aiHoldsTurn(battle: BattleState): boolean {
  if (battle.currentActorId === null) return false;
  const actor = findUnit(battle, battle.currentActorId);
  return actor !== undefined && isAiControlled(actor, DEFAULT_CONTROL_POLICY);
}

/**
 * Advance the live campaign battle by one **AI phase**, then score it.
 *
 * - When the battle is already `finished`, the T120 reducer applies the
 *   outcome, the calendar advances a day and a {@link CampaignResult} is set.
 * - Otherwise, if the enemy holds the turn, `runAiUntilPlayer` takes every
 *   consecutive hostile turn and returns control to the company (or finishes
 *   the objective).
 * - When a company soldier holds the turn, this is a no-op — the player acts.
 *
 * Deterministic: the enemy plans through the seeded utility AI and `step`
 * (T119), so the same state always produces the same run.
 */
export function advanceCampaignBattle(state: CampaignState): CampaignUpdate {
  const battle = state.battle;
  if (state.contractId === null || battle === null || state.result !== null) {
    return { state, battle, events: [] };
  }
  if (battle.phase === "finished") {
    return settleCampaignBattle(state, battle);
  }
  if (!aiHoldsTurn(battle)) {
    return { state, battle, events: [] };
  }

  const run = runAiUntilPlayer(battle, { policy: DEFAULT_CONTROL_POLICY, ai: AGGRESSIVE_FIELD_AI });
  if (run.state.phase === "finished") {
    const settled = settleCampaignBattle(state, run.state);
    return { state: settled.state, battle: null, events: run.events };
  }
  const next: CampaignState = { ...state, battle: run.state };
  return { state: next, battle: run.state, events: run.events };
}

/** Whether the live campaign battle is waiting on an AI-controlled soldier. */
export function campaignAiHoldsTurn(state: CampaignState): boolean {
  return (
    state.contractId !== null &&
    state.battle !== null &&
    state.result === null &&
    aiHoldsTurn(state.battle)
  );
}

/**
 * Take exactly **one** AI soldier's turn in the live campaign battle (and settle
 * it if that turn ends the action), so the caller can pace the enemy phase one
 * action at a time. Returns the unchanged state when no AI soldier holds turn.
 */
export function runCampaignTurn(state: CampaignState): CampaignUpdate {
  const battle = state.battle;
  if (state.contractId === null || battle === null || state.result !== null) {
    return { state, battle, events: [] };
  }
  if (battle.phase === "finished") return settleCampaignBattle(state, battle);
  if (!aiHoldsTurn(battle)) return { state, battle, events: [] };

  const run = runAiUntilPlayer(battle, {
    policy: DEFAULT_CONTROL_POLICY,
    ai: AGGRESSIVE_FIELD_AI,
    maxTurns: 1,
  });
  if (run.state.phase === "finished") {
    const settled = settleCampaignBattle(state, run.state);
    return { state: settled.state, battle: null, events: run.events };
  }
  const next: CampaignState = { ...state, battle: run.state };
  return { state: next, battle: run.state, events: run.events };
}

/**
 * Auto-battle the **rest** of the action: hand both the enemy and the company
 * to the AI (T098) and run until the objective resolves, then apply the
 * outcome. A convenience for a decisive "commit the company" order and for a
 * hands-off test path; the deterministic auto-battle makes it as reproducible
 * as hand-played turns.
 */
export function resolveCampaignBattle(state: CampaignState): CampaignUpdate {
  const battle = state.battle;
  if (state.contractId === null || battle === null || state.result !== null) {
    return { state, battle, events: [] };
  }
  if (battle.phase === "finished") {
    return settleCampaignBattle(state, battle);
  }

  const policy = autoBattleAllies(DEFAULT_CONTROL_POLICY, "all");
  const run = runAiUntilPlayer(battle, { policy, ai: AGGRESSIVE_FIELD_AI });
  if (run.state.phase === "finished") {
    const settled = settleCampaignBattle(state, run.state);
    return { state: settled.state, battle: null, events: run.events };
  }
  const next: CampaignState = { ...state, battle: run.state };
  return { state: next, battle: run.state, events: run.events };
}

/**
 * Apply a finished battle to the campaign: the T120 reducer pays the rewards
 * (or records the loss), recovers/removes casualties, clears the posting and
 * advances the story, then the calendar turns one day. The returned state has
 * `result` set and no live battle.
 *
 * Pure and deterministic; the input state is untouched.
 */
function settleCampaignBattle(state: CampaignState, battle: BattleState): CampaignUpdate {
  const contractId = state.contractId;
  if (contractId === null) {
    return { state, battle: null, events: [] };
  }

  // T179 — the region's law settles who gets up again. `battle.rules.field`
  // carries the regime (T172/T173), so the settlement asks the battle instead of
  // a caller guessing: a No-Man's Land makes every fallen soldier a permanent
  // loss, ordinary ground recovers them.
  const field = battle.rules.field;
  const companyUnits = battle.units.filter((unit) => unit.side === "company");
  const { lostIds } = resolveAftermath(field, companyUnits);
  const commanderId = battle.rules.commanderId;
  const commanderLost =
    commanderId !== undefined &&
    lostIds.some((id) => id === commanderId) &&
    commanderKoEndsCampaign(field);

  const report = battleReportFromState(battle, contractId, { lostIds });
  const dayBefore = state.save.calendar.day;
  const crownsBefore = state.save.company.crowns;
  const honoursBefore = state.save.company.honours;

  const settledSave = advanceCampaignDay(applyBattleOutcome(state.save, report), 1);

  const result: CampaignResult = {
    contractId,
    contractName: requireContract(contractId).name,
    outcome: report.outcome,
    victory: report.outcome === "companyVictory",
    dayBefore,
    dayAfter: settledSave.calendar.day,
    crownsBefore,
    crownsAfter: settledSave.company.crowns,
    honoursBefore,
    honoursAfter: settledSave.company.honours,
    lostIds,
    campaignOver: commanderLost,
  };

  return {
    state: { save: settledSave, contractId: null, battle: null, result },
    battle: null,
    events: [],
  };
}

/** Clear the result summary (the player has read it) and return to camp. */
export function dismissCampaignResult(state: CampaignState): CampaignState {
  return state.result === null ? state : { ...state, result: null };
}

/**
 * Replace one soldier's roster record from a camp edit (T196).
 *
 * The camp's barracks and kit screens show a soldier; a change there has to
 * reach the roster the Field deploys from, so this writes it through the
 * engine's `withRosterMember` (which re-validates through the authored
 * factories). A soldier who is not on the roll leaves the state untouched.
 *
 * Pure: a new {@link CampaignState} is returned.
 */
export function updateRosterMember(state: CampaignState, member: RosterMemberInit): CampaignState {
  const company = withRosterMember(state.save.company, member);
  if (company === state.save.company) return state;
  return { ...state, save: { ...state.save, company } };
}

/**
 * Trade kit with a depot for the **campaign** (T197).
 *
 * The Quartermaster is not a preview: a purchase spends the war chest the Mess
 * and the contract requirements read, and moves the item into the reserve the
 * barracks equips from. The engine's `buyKit`/`sellKit` (T075) own the
 * power-adjusted price and the reserve bookkeeping, so this only writes the
 * result back into the save.
 *
 * Returns the same state when the trade is refused (an item the depot does not
 * stock, kit the reserve does not hold, or a war chest that cannot pay) — ask
 * `canBuy`/`canSell` for the reason.
 */
export function tradeKit(
  state: CampaignState,
  depot: CampaignDepot,
  itemId: string,
  direction: "buy" | "sell",
): CampaignState {
  const company = state.save.company;
  const inventory = state.save.inventory;
  if (direction === "buy") {
    if (!canBuy(company, depot, itemId)) return state;
    const trade = buyKit(company, inventory, depot, itemId);
    return {
      ...state,
      save: { ...state.save, company: trade.company, inventory: trade.inventory },
    };
  }
  if (!canSell(company, inventory, depot, itemId)) return state;
  const trade = sellKit(company, inventory, depot, itemId);
  return {
    ...state,
    save: { ...state.save, company: trade.company, inventory: trade.inventory },
  };
}

/**
 * Place a **Campaign Marker** on the campaign map (T198).
 *
 * The map is the campaign's, not a prototype: a placement the player makes is
 * the one the theatre reports and the one a later travel plan reads. Returns the
 * state unchanged when the slot refuses the marker.
 */
export function placeCampaignMarker(
  state: CampaignState,
  marker: CampaignMarker,
  at: Coord,
): CampaignState {
  if (placementBlockers(state.save.map, marker, at).length > 0) return state;
  return { ...state, save: { ...state.save, map: placeMarker(state.save.map, marker, at) } };
}

/**
 * March the company to an already-placed region (T198), carrying the theatre and
 * the campaign clock forward by the plan's days.
 */
export function marchToRegion(state: CampaignState, regionId: RegionId): CampaignState {
  const { company } = travelCompany(state.save.company, state.save.map, regionId);
  const days = Math.max(0, company.theatre.day - state.save.company.theatre.day);
  return {
    ...state,
    save: {
      ...state.save,
      company,
      calendar: advanceCampaignDay({ ...state.save, company: state.save.company }, days).calendar,
    },
  };
}

/**
 * Hunt treasure in a placed slot (T198): the map records the hunt and, when the
 * slot has a find, the war chest or the reserve receives it.
 */
export function huntCampaignTreasure(state: CampaignState, at: Coord): CampaignState {
  const placement = placementAt(state.save.map, at);
  if (placement === undefined || isHunted(state.save.map, at)) return state;

  const { map, finds } = huntTreasure(state.save.map, at);
  let inventory = state.save.inventory;
  for (const find of finds) {
    for (let copy = 0; copy < find.count; copy++) {
      if (!isEquipmentKey(find.itemId)) continue;
      inventory = addToInventory(inventory, asEquipmentId(find.itemId));
    }
  }
  // The engine's hunt pays **kit**; the Crowns value of a find is the depot's
  // to decide when it is sold, so nothing else moves here.
  return { ...state, save: { ...state.save, inventory, map } };
}

/**
 * Award a **Commission** to one of the company's soldiers (T183), spending a
 * Regimental Honour. Pure: a new {@link CampaignState} is returned, and the
 * company is left untouched when the award is blocked (no honours, an unknown
 * soldier, one already commissioned) — ask
 * {@link import("../engine/company").commissionBlockers} for the reason.
 *
 * The medal is stored on the company so it rides into **every** future action
 * through `buildBattleFromContract`'s `commissions` option, where the Provost
 * honours it (T174): a commissioned soldier only ever draws a Reprimand.
 */
export function commissionSoldier(state: CampaignState, unitId: UnitId): CampaignState {
  const company = awardCommission(state.save.company, unitId);
  if (company === state.save.company) return state;
  return { ...state, save: { ...state.save, company } };
}

/** Why the campaign cannot commission `unitId` right now (empty ⇒ it can). */
export function campaignCommissionBlockers(
  state: CampaignState,
  unitId: UnitId,
): readonly CommissionBlocker[] {
  return commissionBlockers(state.save.company, unitId);
}

/** The {@link BattleController} for the live campaign battle, or `null`. */
export function campaignBattleController(state: CampaignState): BattleController | null {
  return state.battle === null ? null : createBattleController(state.battle);
}

/** The authored contract's display name, or `null` when none is active. */
export function activeContractName(state: CampaignState): string | null {
  return state.contractId === null ? null : requireContract(state.contractId).name;
}
