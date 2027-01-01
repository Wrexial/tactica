import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancel,
  canEndTurn,
  chooseAction,
  confirmOrder,
  chooseGuardSortie,
  chooseOrderCard,
  chooseVolley,
  invokeGeneralOrderById,
  createBattleController,
  holdOrder,
  selectUnit,
  setCursor,
  setVolleyHonour,
  waitOrder,
  type BattleController,
} from "../app/battleController";
import {
  activeContractName,
  campaignAiHoldsTurn,
  campaignBattleController,
  commissionSoldier,
  createNewCampaign,
  markFirstRunTutorialSeen,
  openingContract,
  restoreCampaign,
  resumeCampaign,
  huntCampaignTreasure,
  marchToRegion,
  placeCampaignMarker,
  recruitReserve,
  recruitingOffers,
  tradeKit,
  updateRosterMember,
  dismissCampaignResult,
  resolveCampaignBattle,
  runCampaignTurn,
  startCampaignBattle,
  type CampaignState,
} from "../app/campaignController";
import { campaignChapter, dailyArticlesFor, isCampaignConcluded } from "../app/campaign";
import { createDemoBattle, DEMO_NAME, resolveDemoBattle } from "../app/demoScenario";
import { asRegionId } from "../engine/ids";
import type { CampaignSave } from "../persist/campaign";
import { GUARD_SORTIE_COST } from "../engine/rules/honour";
import {
  createSkirmishBattle,
  fieldAiHoldsTurn,
  resolveSkirmishBattle,
  runFieldAiTurn,
  SKIRMISH_NAME,
} from "../app/skirmishScenario";
import { createInputController, type InputController } from "../app/input";
import {
  aoePreviewFor,
  areaHitsFor,
  dangerZoneFor,
  elevationDeltaFor,
} from "../app/targetingPreview";
import { actionSpecOf } from "../engine/actions/resolve";
import { findAbility } from "../data/abilities";
import type { Coord } from "../engine/grid";
import { asContractId, type AbilityId } from "../engine/ids";
import { tilesInRange } from "../engine/targeting";
import type { BattleEvent } from "../engine/events";
import type { Objective } from "../engine/objectives";
import { isOutOfAction, type Unit } from "../engine/unit";
import type { ContractDef } from "../data/schema";
import {
  AUTOSAVE_SLOT,
  createIndexedDbSaveStore,
  createMemorySaveStore,
  isIndexedDbAvailable,
  loadCampaignMigrated,
  saveCampaign,
  type SaveStore,
} from "../persist";
import { announce, describeEvents, installAccessibility } from "./a11y";
import { Forecast } from "./Forecast";
import { Guide } from "./Guide";
import { AbilityInfo } from "./AbilityInfo";
import { InfoTip, Tooltip } from "./Tooltip";
import { targetForCursor } from "./battleForecast";
import { Menus, type MenuScreen } from "./Menus";

/**
 * T214 — the order families the band can show. Each is one row; the strip only
 * offers the ones the selected soldier actually has, so the band stays short.
 */
type OrderTabId = "actions" | "volleys" | "orders" | "cards" | "sortie";
import { menuSoldierFromMember, type ScenarioId as MenuScenarioId } from "./menuRoll";
import { Settings } from "./Settings";
import { LobbyScreen } from "./Lobby";
import { TempoTray } from "./TempoTray";
import { TileCard } from "./TileCard";
import { describeTile, tileInfoFor } from "./tileInfo";
import { Tutorial } from "./Tutorial";
import { UnitCard, type UnitCardRole } from "./UnitCard";
import { abilityLabel } from "./unitLabels";
import {
  ANIMATION_TICK_MS,
  animationDurationMs,
  animationsForEvents,
  type BattleAnimation,
} from "../render/animations";
import { createScene, type Scene } from "../render/scene";
import { useTranslation, type MessageKey, type Translator } from "../i18n";

/** The catalog key for each top-level screen, announced when the view changes. */
const SCREEN_KEYS: Readonly<Record<string, MessageKey>> = {
  battle: "screen.battlefield",
  menus: "screen.campOrders",
  posts: "screen.barracks",
  mess: "screen.mess",
  map: "screen.campaignMap",
  depot: "screen.quartermaster",
  saves: "screen.saves",
  settings: "screen.settings",
  lobby: "screen.lobby",
  guide: "screen.guide",
};

/** A controller for the demo action, with the cursor on the acting soldier. */
function initialController(): BattleController {
  const controller = createBattleController(createDemoBattle());
  const actor = controller.battle.units.find(
    (unit) => unit.id === controller.battle.currentActorId,
  );
  return actor !== undefined ? setCursor(controller, actor.at) : controller;
}

/** Human-readable elevation delta for the HUD: `level`, `+2` or `-1`. */
function formatElevation(preview: { readonly delta: number } | null, t: Translator): string {
  if (preview === null) return t("common.none");
  if (preview.delta === 0) return t("hud.elevationLevel");
  return preview.delta > 0 ? `+${preview.delta}` : `${preview.delta}`;
}

/** The browser save backend when available, else the in-memory test double (T102). */
function createDefaultSaveStore(): SaveStore {
  if (isIndexedDbAvailable()) {
    try {
      return createIndexedDbSaveStore();
    } catch {
      // Fall through to the memory backend below.
    }
  }
  return createMemorySaveStore();
}

/** The active action's win condition, in the player's words (T031, mapping §10). */
function objectiveLabel(objective: Objective | null | undefined, t: Translator): string {
  if (objective === null || objective === undefined) return t("contract.battle.objective.none");
  switch (objective.kind) {
    case "annihilation":
      return t("contract.battle.objective.annihilation");
    case "rout":
      return t("contract.battle.objective.rout", { count: objective.defeated });
    case "survive":
      return t("contract.battle.objective.survive", { count: objective.turns });
    case "capture":
      return t("contract.battle.objective.capture");
    case "defend":
      return t("contract.battle.objective.defend", { count: objective.turns });
  }
}

/** The after-action headline for a finished battle's outcome. */
function outcomeLabel(outcome: string, t: Translator): string {
  switch (outcome) {
    case "companyVictory":
      return t("contract.result.victory");
    case "companyDefeat":
      return t("contract.result.defeat");
    default:
      return t("contract.result.draw");
  }
}

/** Beat between a resolved animation and the next AI turn, in milliseconds. */
const AI_THINK_MS = 450;

/** Slack added to an animation batch before field orders unlock, in ms. */
const ANIMATION_BUFFER_MS = 140;

/** Milliseconds per Orders Tempo tick; `0` when the player prefers reduced motion. */
function animationTickMs(): number {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return ANIMATION_TICK_MS;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ANIMATION_TICK_MS;
}

/**
 * Application shell: a full-bleed battlefield canvas with a DOM HUD overlaid.
 *
 * T027's battle controller is the source of truth; this component is a thin
 * bridge. T029's Pixi scene draws the terrain, T030's `render/overlay.ts` draws
 * the move range and planned march, and T030's `app/input.ts` turns pointer,
 * touch and keyboard events back into controller transitions. React never
 * mutates engine state — it only holds the latest immutable controller and
 * re-syncs the overlay when it changes.
 */
export function App() {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const [controller, setController] = useState<BattleController>(initialController);
  const [animations, setAnimations] = useState<readonly BattleAnimation[]>([]);
  // While `busy`, an animation batch is still playing: the AI waits and the
  // player cannot commit orders, so neither races the other's resolution.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const busyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The Orders entry the pointer (or keyboard focus) is over, so its reach can
  // be previewed on the field before the order is chosen.
  const [previewActionId, setPreviewActionId] = useState<AbilityId | null>(null);
  const [inputReady, setInputReady] = useState(false);
  // T194 — a player is either on the **Field** or in the **Camp** (or reading the
  // manual / changing settings). Every camp screen is a screen of the suite, so
  // the shell never needs to know which one.
  const [view, setView] = useState<"battle" | "menus" | "settings" | "lobby" | "guide">("battle");
  // T110 — the drill-square overlay runs on top of the battlefield; it does not
  // change the view, so the field stays the source of truth while it is open.
  // T210 — a **first run** opens it over the campaign's own opening action, so a
  // new player meets the turn and the Orders band before the war opens.
  const [tutorialActive, setTutorialActive] = useState(false);
  const [tutorialOffered, setTutorialOffered] = useState(false);
  // T212 — the briefing's "begin a new campaign" asks once before it wipes the war.
  const [briefingArmed, setBriefingArmed] = useState(false);
  // T214 — which family of orders the band is showing (Actions by default).
  const [orderTab, setOrderTab] = useState<OrderTabId>("actions");
  /** The camp screen the suite is showing (T194). */
  type CampScreen = MenuScreen;

  // T194 — which camp screen the suite opens on. The camp is one screen with a
  // sidebar, so the app shell only passes the entry point.
  // T224 — the camp opens on its **most-used** destination: the company roll,
  // where the player's soldiers and their sheets live. The old "Orders" hub was
  // a menu of menus; the sidebar does that job now.
  const [campScreen, setCampScreen] = useState<CampScreen>("company");
  /** Open the camp, optionally on a named screen (Mess from the briefing, …). */
  const openCamp = useCallback((screen: CampScreen = "company") => {
    setCampScreen(screen);
    setView("menus");
  }, []);
  const controllerRef = useRef(controller);
  const viewRef = useRef(view);
  viewRef.current = view;

  // T121 — the working campaign (save + live battle) and the versioned save
  // backend it autosaves through (T102). The Field's `controller` is the UI
  // view of `campaign.battle` while a contract is being fought.
  //
  // T200 — the **autosave is the game**: the shell starts from the authored
  // opening only until it has asked the store what war was in progress, so a
  // refresh resumes rather than restarting the campaign.
  const [campaign, setCampaign] = useState<CampaignState>(() => createNewCampaign());
  const [store] = useState<SaveStore>(() => createDefaultSaveStore());
  const [resumed, setResumed] = useState(false);
  // Bumped whenever a new campaign battle takes the Field, so React hands the
  // renderer a fresh canvas instead of re-initialising WebGL on the old one
  // (which Pixi cannot do synchronously). See the scene effect below.
  const [fieldEpoch, setFieldEpoch] = useState(0);
  // Which battle owns the Field: the **campaign** contract being fought (T193 —
  // the game), or one of the sandbox scenarios (the authored demo Field, the
  // preset Quick Battle) which are development tools reached from the camp.
  const [fieldMode, setFieldMode] = useState<"demo" | "skirmish" | "campaign">("campaign");
  const campaignRef = useRef(campaign);
  campaignRef.current = campaign;
  // The shared Field-AI timer reads the live mode so a pending enemy turn is
  // discarded rather than applied to whichever battle took the Field next.
  const fieldModeRef = useRef(fieldMode);
  fieldModeRef.current = fieldMode;

  // The last order's events, tracked by identity so its animation cues and
  // screen-reader announcement play exactly **once**. The controller object is
  // replaced on every cursor move, selection and menu step, so keying the
  // effects on the controller replays the last march's animation each time.
  const playedEventsRef = useRef<readonly BattleEvent[] | null>(null);
  const announcedEventsRef = useRef<readonly BattleEvent[] | null>(null);

  const applyController = useCallback((next: BattleController) => {
    // Update the ref synchronously so fast key sequences never read a stale
    // controller before React has re-rendered.
    controllerRef.current = next;
    setController(next);
    // Keep the campaign's copy of the active battle in step with the Field so
    // the AI phase and the after-action reducer see the player's orders.
    setCampaign((current) =>
      current.contractId === null || current.battle === next.battle
        ? current
        : { ...current, battle: next.battle },
    );
  }, []);

  // T143 — one shared Field-AI step for the sandbox demo, Quick Battle and the
  // campaign. A campaign action settles through its controller when the battle
  // ends; every other mode is a plain `BattleState` driven by the same runner.
  const runFieldAiStep = useCallback(() => {
    if (fieldModeRef.current === "campaign") {
      const update = runCampaignTurn(campaignRef.current);
      setCampaign(update.state);
      const next = campaignBattleController(update.state);
      if (next !== null) applyController({ ...next, lastEvents: update.events });
      return;
    }

    const update = runFieldAiTurn(controllerRef.current.battle);
    if (update === null) return;
    applyController({ ...createBattleController(update.battle), lastEvents: update.events });
  }, [applyController]);

  // T143 — pace every hostile turn through the same gate: wait out the current
  // animation (`busy`) and the `AI_THINK_MS` beat, then take one AI turn. The
  // mode only chooses which battle state the shared driver reads, so the
  // opening demo Field can never silently skip its enemy phase.
  useEffect(() => {
    if (busy) return;
    const holds =
      fieldMode === "campaign"
        ? campaignAiHoldsTurn(campaign)
        : fieldAiHoldsTurn(controller.battle);
    if (!holds) return;
    const mode = fieldMode;
    const timer = setTimeout(() => {
      // A mode switch, or an animation that started while we waited, owns the
      // Field now; drop this turn instead of acting on the wrong board.
      if (busyRef.current || fieldModeRef.current !== mode) return;
      runFieldAiStep();
    }, AI_THINK_MS);
    return () => clearTimeout(timer);
  }, [campaign, controller, busy, fieldMode, runFieldAiStep]);

  // T200 — resume the war that was in progress. The load runs once, before the
  // autosave effect below is allowed to write, so a refresh never overwrites the
  // autosave with a freshly invented campaign. A missing or unreadable slot
  // starts the authored opening instead of failing.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const saved = await loadCampaignMigrated(store, AUTOSAVE_SLOT);
        if (cancelled) return;
        if (saved !== null) {
          const resumedState = resumeCampaign(saved);
          setCampaign(resumedState);
          const field = campaignBattleController(resumedState);
          if (field !== null) {
            setFieldMode("campaign");
            setFieldEpoch((current) => current + 1);
            applyController(field);
          }
        }
      } catch {
        // A corrupt autosave must not brick the build: fall through to the
        // authored opening, which is already in state.
      } finally {
        if (!cancelled) setResumed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyController, store]);

  // T210 — offer the Drill Square on the **first run**, once the campaign's
  // opening action is on the Field. It runs over the player's own company rather
  // than a sandbox board, and dismissing it marks the save so it never returns.
  useEffect(() => {
    if (tutorialOffered || !resumed) return;
    if (fieldMode !== "campaign" || campaign.battle === null) return;
    if (campaign.save.progress.tutorialSeen) {
      setTutorialOffered(true);
      return;
    }
    setTutorialOffered(true);
    setTutorialActive(true);
  }, [campaign.battle, campaign.save.progress.tutorialSeen, fieldMode, resumed, tutorialOffered]);

  // T102 — rolling autosave: every change to the working campaign is written to
  // the dedicated autosave slot, so the company always has a restore point.
  useEffect(() => {
    // T200 — never write the autosave before the resume has been attempted, or a
    // page load would overwrite the war it was about to restore.
    if (!resumed) return;
    void saveCampaign(store, AUTOSAVE_SLOT, campaign.save, {
      label: t("saves.campaignLabel", {
        company: campaign.save.company.name,
        day: campaign.save.company.theatre.day,
      }),
    }).catch(() => {
      // A failed autosave must never break the action; the manual Saves screen
      // reports backend errors to the player.
    });
  }, [campaign.save, resumed, store, t]);

  // T109 — accessibility basics: mirror the OS motion preference and the saved
  // colour-blind palette onto the root, and create the shared live region.
  useEffect(() => installAccessibility(), []);

  // Drop any pending animation-gate timer on unmount.
  useEffect(() => () => clearTimeout(busyTimerRef.current), []);

  // Announce the active screen for screen-reader users as they move in and out
  // of the camp. Harmless on the first mount and on every subsequent change.
  useEffect(() => {
    announce(t(SCREEN_KEYS[view] ?? "screen.fallback"));
  }, [t, view]);

  // Keyboard/gamepad navigation between the field and the camp (T087). These
  // callbacks are stable so the scene + input effect never tears down on a view
  // change; the input controller reads the live view through `viewRef`.
  const returnToField = useCallback(() => {
    setView((current) => (current === "battle" ? current : "battle"));
    // Hand the grid back the cursor: drop focus from the camp control.
    if (typeof document !== "undefined") {
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  }, []);

  const toggleCamp = useCallback(() => {
    setView((current) => (current === "battle" ? "menus" : "battle"));
  }, []);

  // T143 — changing which battle owns the Field clears any pending animation
  // gate and the previous action's log, so the incoming mode starts from a
  // clean turn instead of inheriting the outgoing board's `busy` lock.
  const resetFieldActivity = useCallback(() => {
    clearTimeout(busyTimerRef.current);
    busyTimerRef.current = undefined;
    busyRef.current = false;
    setBusy(false);
    setAnimations([]);
    playedEventsRef.current = null;
    announcedEventsRef.current = null;
  }, []);

  // T121 — the Officers' Mess hands an accepted contract to the campaign: the
  // fee is paid, the battle is deployed and the enemy's opening turns are taken
  // before the player ever sees the Field.
  const acceptContract = useCallback(
    (contract: ContractDef) => {
      resetFieldActivity();
      const started = startCampaignBattle(campaignRef.current, asContractId(contract.id));
      setCampaign(started);
      setFieldMode("campaign");
      const field = campaignBattleController(started);
      if (field !== null) {
        setFieldEpoch((current) => current + 1);
        applyController(field);
      }
      // The Mess stays put: the player sees the fee leave the war chest and the
      // post marked "Posted", then takes the Field when ready. The Field already
      // holds the deployed battle, so the briefing gives way to it on return.
    },
    [applyController, resetFieldActivity],
  );

  // The opening Field: a fresh sandbox action with its own objective, cursor on
  // the acting soldier. Used for the initial mount and the result's restart.
  const startDemo = useCallback(() => {
    resetFieldActivity();
    setFieldMode("demo");
    setFieldEpoch((current) => current + 1);
    setView("battle");
    if (typeof document !== "undefined") {
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
    applyController(initialController());
  }, [applyController, resetFieldActivity]);

  // Quick Battle: start (or restart) the preset two-team scene on the Field.
  const startSkirmish = useCallback(() => {
    resetFieldActivity();
    setFieldMode("skirmish");
    setFieldEpoch((current) => current + 1);
    setView("battle");
    // Hand the grid control back from the nav button that started the scene.
    if (typeof document !== "undefined") {
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
    applyController(createBattleController(createSkirmishBattle()));
  }, [applyController, resetFieldActivity]);

  /**
   * T201 — restore a save the player chose in the camp's Saves screen.
   *
   * A restore replaces the **whole** war: the ledger, the live battle the save's
   * own contract implies, and the Field's renderer. Anything less would leave
   * the previous campaign's battle on the board.
   */
  /** The idle Field controller a campaign with no live action shows behind its briefing. */
  const fallbackController = useCallback(() => createBattleController(createDemoBattle()), []);

  const restoreSavedCampaign = useCallback(
    (save: CampaignSave) => {
      resetFieldActivity();
      const restored = restoreCampaign(save);
      setCampaign(restored);
      setFieldMode("campaign");
      setFieldEpoch((current) => current + 1);
      const field = campaignBattleController(restored);
      applyController(field ?? fallbackController());
    },
    [applyController, fallbackController, resetFieldActivity],
  );

  /**
   * T202 — begin a brand-new campaign: the authored opening, day 12, from a
   * clean Field. The Saves screen arms the action behind a confirmation because
   * it overwrites the autosave.
   */
  const beginNewCampaign = useCallback(() => {
    setBriefingArmed(false);
    resetFieldActivity();
    const fresh = createNewCampaign();
    setCampaign(fresh);
    setFieldMode("campaign");
    setFieldEpoch((current) => current + 1);
    applyController(fallbackController());
    setView("battle");
  }, [applyController, fallbackController, resetFieldActivity]);

  /**
   * T194 — open a **sandbox scenario** from the camp. These are development
   * tools (the authored demo Field, the preset Quick Battle, the Drill Square,
   * the lockstep lobby), so they live behind the camp's Scenarios screen instead
   * of in the game's navigation.
   */
  const openScenario = useCallback(
    (id: MenuScenarioId) => {
      switch (id) {
        case "quick-battle":
          startSkirmish();
          return;
        case "sandbox":
          startDemo();
          return;
        case "tutorial":
          setView("battle");
          setTutorialActive(true);
          return;
        case "lobby":
          setView("lobby");
          return;
      }
    },
    [startDemo, startSkirmish],
  );

  // Quick Battle: hand the rest of the action to the deterministic AI and show
  // the result.
  const resolveSkirmish = useCallback(() => {
    const update = resolveSkirmishBattle(controllerRef.current.battle);
    applyController({ ...createBattleController(update.battle), lastEvents: update.events });
  }, [applyController]);

  // Opening sandbox: the same deterministic auto-battle, so the initial Field
  // can also be played out to a result (T146).
  const resolveDemo = useCallback(() => {
    const update = resolveDemoBattle(controllerRef.current.battle);
    applyController({ ...createBattleController(update.battle), lastEvents: update.events });
  }, [applyController]);

  // Commit the company to a decisive auto-battle: both sides are played by the
  // deterministic AI until the objective resolves (T098/T119).
  const resolveCampaign = useCallback(() => {
    const update = resolveCampaignBattle(campaignRef.current);
    setCampaign(update.state);
    const next = campaignBattleController(update.state);
    if (next !== null) applyController({ ...next, lastEvents: update.events });
  }, [applyController]);

  /**
   * T193 — whether the Field has a **live action** to show. In campaign mode
   * that means an accepted contract with its battle in progress; the sandbox
   * scenarios always do. With none, the Field shows the camp briefing instead of
   * a commandable board, so the player can never issue a demo order by accident.
   */
  /**
   * T214 — the order families this battle actually has, in band order. A soldier
   * with no Volley, no privilege and no card never sees those tabs, so the strip
   * grows with the war rather than being a fixed row of empty options.
   */
  const availableOrderTabs = useMemo(() => {
    const tabs: { id: OrderTabId; labelKey: MessageKey; count: number }[] = [];
    if (controller.actions.length > 0) {
      tabs.push({ id: "actions", labelKey: "hud.tab.actions", count: controller.actions.length });
    }
    if (controller.volleys.length > 0) {
      tabs.push({ id: "volleys", labelKey: "hud.tab.volleys", count: controller.volleys.length });
    }
    if (controller.generalOrders.length > 0) {
      tabs.push({
        id: "orders",
        labelKey: "hud.tab.orders",
        count: controller.generalOrders.length,
      });
    }
    if (controller.orderCards.length > 0) {
      tabs.push({ id: "cards", labelKey: "hud.tab.cards", count: controller.orderCards.length });
    }
    if (controller.guardSorties.length > 0) {
      tabs.push({
        id: "sortie",
        labelKey: "hud.tab.sortie",
        count: controller.guardSorties.length,
      });
    }
    return tabs;
  }, [
    controller.actions,
    controller.generalOrders,
    controller.guardSorties,
    controller.orderCards,
    controller.volleys,
  ]);

  // The tab actually shown: the chosen one when this soldier has it, else the
  // first family it does have. A soldier swap can never leave the band empty.
  const activeOrderTab =
    availableOrderTabs.find((tab) => tab.id === orderTab)?.id ??
    availableOrderTabs[0]?.id ??
    "actions";

  // T210 — the first posting this company can fight, if any.
  const opening = useMemo(() => openingContract(campaign), [campaign]);

  const hasLiveAction =
    fieldMode !== "campaign" ||
    (campaign.contractId !== null && campaign.battle !== null && campaign.result === null);

  // T219/T220 — how much of the stage the bottom dock covers. The dock reports
  // its own height so the camera can frame the board into the clear field above
  // it, and so anchored cards never park behind a bar. The reading is monotone
  // per field: a bar that gets shorter (aiming hides the tray) must not yank the
  // camera mid-turn.
  const dockRef = useRef<HTMLDivElement>(null);
  const [dockInset, setDockInset] = useState(0);

  useEffect(() => {
    setDockInset(0);
  }, [fieldEpoch]);

  useEffect(() => {
    const dock = dockRef.current;
    if (view !== "battle" || dock === null) return undefined;
    const measure = (): void => {
      const height = Math.round(dock.getBoundingClientRect().height);
      setDockInset((current) => Math.max(current, height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [view, hasLiveAction, fieldEpoch]);

  useEffect(() => {
    sceneRef.current?.setHudInset({ bottom: dockInset });
  }, [dockInset, inputReady]);

  // Close the after-action report and return to the Mess to take the next post.
  // T193 — the Field then shows the campaign's briefing rather than a sandbox
  // board, so a finished contract is never left lying on the battlefield.
  const dismissResult = useCallback(() => {
    resetFieldActivity();
    setCampaign((current) => dismissCampaignResult(current));
    setFieldMode("campaign");
    setFieldEpoch((current) => current + 1);
    openCamp("mess");
  }, [openCamp, resetFieldActivity]);

  // Targeting preview (T085): reach, area footprint, danger zone and elevation.
  // Derived purely from the controller so the overlay and the HUD read the same
  // numbers; the overlay itself only draws what it is handed.
  const targeting = useMemo(() => {
    const map = controller.battle.map;
    const cursor = controller.cursor;
    const spec =
      controller.pendingActionId === null
        ? null
        : (actionSpecOf(controller.battle, controller.pendingActionId) ?? null);

    const areaTiles =
      controller.phase === "target" && cursor !== null && spec !== null
        ? aoePreviewFor(map, cursor, spec)
        : [];
    const areaHits = areaTiles.length === 0 ? [] : areaHitsFor(controller.battle.units, areaTiles);

    const danger = controller.selectedUnitId === null ? [] : dangerZoneFor(controller.battle);

    const referenceId = controller.selectedUnitId ?? controller.battle.currentActorId;
    const reference =
      referenceId === null
        ? null
        : (controller.battle.units.find((unit) => unit.id === referenceId)?.at ?? null);
    const elevation =
      cursor !== null && reference !== null
        ? { at: cursor, delta: elevationDeltaFor(map, reference, cursor) }
        : null;

    return { areaTiles, areaHits, danger, elevation };
  }, [controller]);

  // Orders hover preview: the tiles an action would reach from the selected
  // soldier, computed without touching the engine so a browse costs nothing.
  // Once an order is actually being aimed, the controller's own `targetTiles`
  // take over (see `targetRangeTiles` below).
  const previewRange = useMemo(() => {
    if (previewActionId === null || !controller.canAct) return [];
    if (controller.phase === "target" || controller.phase === "confirm") return [];
    const unit =
      controller.selectedUnitId === null
        ? null
        : (controller.battle.units.find(
            (candidate) => candidate.id === controller.selectedUnitId,
          ) ?? null);
    const spec = actionSpecOf(controller.battle, previewActionId);
    if (unit === null || spec === undefined) return [];
    return tilesInRange(controller.battle.map, unit.at, { min: 0, max: spec.range });
  }, [previewActionId, controller]);

  /** The reach the overlay should paint: a live aim, else the hover preview. */
  const targetRangeTiles =
    controller.phase === "target" || controller.phase === "confirm"
      ? controller.targetTiles
      : previewRange;

  // Battle forecast (T086): the aim, once chosen, is projected through the
  // engine's rules so the confirm prompt can show odds and reaction risk before
  // the order is committed. Derived purely from the controller, like targeting.
  const forecast = useMemo(() => {
    if (controller.phase !== "target" && controller.phase !== "confirm") return null;
    const actorId = controller.selectedUnitId;
    if (actorId === null || controller.pendingActionId === null) return null;
    const spec = actionSpecOf(controller.battle, controller.pendingActionId);
    if (spec === undefined) return null;
    const target =
      controller.pendingTarget ??
      (controller.cursor === null ? null : targetForCursor(controller.battle, controller.cursor));
    if (target === null) return null;
    return { actorId, spec, target };
  }, [controller]);

  // T135 — the tile the forecast card anchors beside: the aimed-at soldier's
  // tile, or the aimed tile for ground-target orders (self-target aims at the
  // actor). Kept separate from the projection so the card can be placed through
  // the live camera without `Forecast` itself knowing the rules of targeting.
  const forecastAnchor = useMemo((): Coord | null => {
    if (forecast === null) return null;
    const target = forecast.target;
    if (target.kind === "self") {
      const actorUnit = controller.battle.units.find((unit) => unit.id === forecast.actorId);
      return actorUnit?.at ?? null;
    }
    if (target.kind === "unit") {
      const unit = controller.battle.units.find((candidate) => candidate.id === target.unitId);
      return unit?.at ?? null;
    }
    return target.at;
  }, [forecast, controller.battle.units]);

  // The active board's identity. `step` keeps the map reference stable across
  // orders, so this changes only when the Field switches battles (T121); the
  // scene then rebuilds around the new board.
  const fieldMap = controller.battle.map;

  // Scene + input lifecycle. The input binding waits for Pixi to be ready so
  // the first click unprojects through a correctly framed camera.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    let disposed = false;
    let input: InputController | null = null;
    const scene = createScene(canvas, fieldMap);
    sceneRef.current = scene;

    void scene.ready.then(() => {
      if (disposed) return;
      input = createInputController({
        canvas,
        getCamera: () => scene.camera,
        getController: () => controllerRef.current,
        // Orders are ignored while an animation or the AI phase resolves.
        getLocked: () => busyRef.current,
        onControllerChange: applyController,
        getView: () => (viewRef.current === "battle" ? "battle" : "menu"),
        onBack: returnToField,
        onOpenMenu: toggleCamp,
      });
      // Flag input as bound so tests (and anything else that must not race the
      // async Pixi init) can wait for it before dispatching key/pointer events.
      setInputReady(true);
    });

    return () => {
      disposed = true;
      setInputReady(false);
      input?.dispose();
      scene.dispose();
      sceneRef.current = null;
    };
  }, [fieldMap, fieldEpoch, applyController, returnToField, toggleCamp]);

  // Sync the scene (units), overlay and animations to the controller after
  // every transition. Animation cues are derived **only** from the engine
  // events the last order emitted (`lastEvents`), never from a state diff.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const map = controller.battle.map;
    const units = controller.battle.units;
    const unitById = new Map(units.map((unit) => [unit.id, unit] as const));
    scene.setUnits(units, controller.battle.tempo);
    scene.overlay.setDangerZone(targeting.danger, map);
    scene.overlay.setMoveRange(
      controller.moveRange.map((tile) => tile.at),
      map,
    );
    scene.overlay.setTargetRange(targetRangeTiles, map);
    scene.overlay.setArea({ tiles: targeting.areaTiles, hits: targeting.areaHits }, map);
    scene.overlay.setElevationPreview(targeting.elevation, map);
    scene.overlay.setPath(controller.pendingPath ?? [], map);
    scene.overlay.setCursor(controller.cursor, map);

    const cues = animationsForEvents(controller.lastEvents, {
      unitAt: (unitId) => unitById.get(unitId)?.at,
      unitName: (unitId) => unitById.get(unitId)?.name,
    });
    // Replay a dispatch's cues only when it actually produced new events; the
    // unit/overlay sync above still runs on every controller change.
    if (controller.lastEvents !== playedEventsRef.current) {
      playedEventsRef.current = controller.lastEvents;
      scene.playAnimations(cues);
      setAnimations(cues);
      // Hold orders until the batch has finished playing, so the AI (or the
      // player) cannot act on top of an unresolved action.
      const duration = animationDurationMs(cues, animationTickMs());
      if (duration > 0) {
        busyRef.current = true;
        setBusy(true);
        clearTimeout(busyTimerRef.current);
        busyTimerRef.current = setTimeout(() => {
          busyRef.current = false;
          setBusy(false);
        }, duration + ANIMATION_BUFFER_MS);
      }
    }
  }, [controller, targeting, targetRangeTiles]);

  // T109 — read the resolved battle events aloud through the live region, so a
  // screen-reader player hears the same report the battle log shows. The
  // description is pure (`describeEvents`) and skips bookkeeping events.
  useEffect(() => {
    if (controller.lastEvents === announcedEventsRef.current) return;
    announcedEventsRef.current = controller.lastEvents;
    const text = describeEvents(controller.lastEvents, {
      unitName: (unitId) => controller.battle.units.find((unit) => unit.id === unitId)?.name,
    });
    if (text.length > 0) announce(text);
  }, [controller]);

  const actor = useMemo(() => {
    const id = controller.battle.currentActorId;
    return id === null ? null : (controller.battle.units.find((unit) => unit.id === id) ?? null);
  }, [controller.battle]);

  const selected = useMemo(
    () =>
      controller.selectedUnitId === null
        ? null
        : (controller.battle.units.find((unit) => unit.id === controller.selectedUnitId) ?? null),
    [controller.battle, controller.selectedUnitId],
  );

  // T134 — the soldier whose card is shown. The card is an on-demand
  // readout docked bottom-left in `.field-dock`, shown for a **selected**
  // soldier, or for whichever soldier the cursor is deliberately inspecting
  // (a hovered soldier that is not the current actor). It is intentionally
  // **not** painted for the acting soldier merely because the cursor happens
  // to rest on its tile, and it is dismissed while aiming — the Orders band
  // needs the room and the field must stay clear for targeting.
  const focus = useMemo((): { readonly unit: Unit; readonly role: UnitCardRole } | null => {
    if (controller.phase === "target" || controller.phase === "confirm") return null;
    if (selected !== null) return { unit: selected, role: "selected" };
    const cursor = controller.cursor;
    const hovered =
      cursor === null
        ? null
        : (controller.battle.units.find(
            (unit) => unit.at.x === cursor.x && unit.at.y === cursor.y,
          ) ?? null);
    if (hovered !== null && hovered.id !== actor?.id) return { unit: hovered, role: "hovered" };
    return null;
  }, [controller.battle.units, controller.cursor, controller.phase, selected, actor]);

  // T145 — the tile under the cursor, projected for the terrain inspector.
  // The reference is the selected soldier, or the acting one when nothing is
  // selected, so the card's elevation delta reads "relative to me".
  const tileInfo = useMemo(() => {
    const cursor = controller.cursor;
    if (cursor === null) return null;
    const referenceId = controller.selectedUnitId ?? controller.battle.currentActorId;
    const reference =
      referenceId === null
        ? null
        : (controller.battle.units.find((unit) => unit.id === referenceId)?.at ?? null);
    return tileInfoFor(controller.battle.map, cursor, reference, controller.battle.units);
  }, [controller]);

  // The screen-reader / e2e summary mirrors the anchored tile card exactly.
  const tileSummary = tileInfo === null ? t("common.none") : describeTile(tileInfo, t);

  const cursorLabel =
    controller.cursor === null
      ? t("common.none")
      : `${controller.cursor.x}, ${controller.cursor.y}`;

  return (
    <div className="app">
      <a
        className="skip-link"
        href="#main-content"
        data-testid="skip-link"
        onClick={(event) => {
          // Manage focus ourselves rather than let the fragment jump move it,
          // so the next Tab starts inside the battlefield/camp stage.
          event.preventDefault();
          const target = document.getElementById("main-content");
          if (target !== null) {
            target.focus();
            target.scrollIntoView({ block: "start" });
            window.history.replaceState(null, "", "#main-content");
          }
        }}
      >
        {t("app.skipToBattlefield")}
      </a>
      <header className="topbar">
        <div className="brand">
          <p className="kicker">{t("app.kicker")}</p>
          <h1>{t("app.title")}</h1>
        </div>
        <span className="badge">{t("app.badge")}</span>
      </header>

      <nav className="viewnav" aria-label={t("nav.label")}>
        {/* T194 — four places, not ten: the Field (the war), the Camp (the
            company), the Field Manual and Settings. Everything the old tabs
            opened is a camp screen, reached from the camp's own sidebar. */}
        <button
          type="button"
          className={view === "battle" ? "viewnav__button is-active" : "viewnav__button"}
          data-testid="nav-battle"
          aria-pressed={view === "battle"}
          onClick={() => setView("battle")}
        >
          {t("nav.battlefield")}
        </button>
        <button
          type="button"
          className={view === "menus" ? "viewnav__button is-active" : "viewnav__button"}
          data-testid="nav-menu"
          aria-pressed={view === "menus"}
          onClick={() => openCamp("company")}
        >
          {t("nav.camp")}
        </button>
        <button
          type="button"
          className={view === "guide" ? "viewnav__button is-active" : "viewnav__button"}
          data-testid="nav-guide"
          aria-pressed={view === "guide"}
          onClick={() => setView("guide")}
        >
          {t("nav.guide")}
        </button>
        <button
          type="button"
          className={view === "settings" ? "viewnav__button is-active" : "viewnav__button"}
          data-testid="nav-settings"
          aria-pressed={view === "settings"}
          onClick={() => setView("settings")}
        >
          {t("nav.settings")}
        </button>
        <a
          className="viewnav__button viewnav__discord"
          data-testid="nav-discord"
          href="https://discord.gg/as4nU8eVaw"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("nav.discord")}
        </a>
      </nav>

      <main className="stage" id="main-content" tabIndex={-1} aria-label={t("stage.label")}>
        <canvas
          key={fieldEpoch}
          ref={canvasRef}
          className="battlefield"
          data-testid="battle-canvas"
          data-input-ready={inputReady}
          role="img"
          aria-label={t("canvas.label")}
        />

        {/* T137 — the battle log is the last survivor of the old side column:
            it collapses behind a toggle so the field keeps its room. The log
            list (`animation-log`) and its cue entries are unchanged. */}
        {view === "battle" && (
          <details className="battle-log" data-testid="battle-log">
            <summary className="battle-log__toggle">
              <span className="battle-log__title" role="heading" aria-level={3}>
                {t("hud.battleLog")}
              </span>
              <span className="battle-log__count" aria-hidden="true">
                {animations.length}
              </span>
            </summary>
            <ol
              className="battle-log__list"
              data-testid="animation-log"
              aria-label={t("hud.battleLogLabel")}
            >
              {animations.map((animation, index) => (
                <li
                  key={`${animation.kind}-${index}`}
                  data-testid={`animation-${index}`}
                  data-kind={animation.kind}
                >
                  {animation.label}
                </li>
              ))}
            </ol>
          </details>
        )}

        {/* T135 — the forecast card, anchored beside the aimed-at soldier
            through the live camera projection (T133) rather than the side
            panel. The engine projection still supplies every number. */}
        {view === "battle" && forecast !== null && (
          <Forecast
            battle={controller.battle}
            actorId={forecast.actorId}
            spec={forecast.spec}
            target={forecast.target}
            anchorAt={forecastAnchor}
            sceneRef={sceneRef}
            canvasRef={canvasRef}
            ready={inputReady}
            insets={{ bottom: dockInset }}
          />
        )}

        {/* T135 — the field's bottom dock: the compact command band (FFT Blue's
            `ActionMenu`) stacks directly above the Orders Tempo tray so the two
            bottom surfaces never overlap. Pointer events pass through the dock
            so it never steals a click from the field. T193 — with no live action
            there is nothing to command, so the dock steps aside for the briefing. */}
        {view === "battle" && hasLiveAction && (
          <div
            className="field-dock"
            ref={dockRef}
            data-aiming={controller.phase === "target" || controller.phase === "confirm"}
          >
            {/* T220 — the dock is a three-column tray: **who** is in focus on
                the left, **what you can order** in the middle, and **the ground
                under the cursor** on the right, with the Orders Tempo rail
                across the foot. Nothing is parked over the battlefield. */}
            <div className="field-dock__aside field-dock__aside--left">
              {/* T134 — the per-character card for the inspected soldier
                  (selected, or a hovered soldier the player is looking over). */}
              {focus !== null && <UnitCard unit={focus.unit} role={focus.role} />}
            </div>
            <div className="field-dock__main">
              {/* T220 — the readout is **one line** at rest: who is acting, the
                phase, the cursor and the ground under it. The rest of the old
                ten-term strip folds into a "Field state" disclosure, and a
                single `?` opens the glossary. Every `hud-*` id from the retired
                side panel is still in the DOM, so the specs keep their contract
                while the field gets its bottom third back. */}
              <section className="field-readout" aria-label={t("hud.orders")}>
                {/* T134 — the selected soldier is announced to assistive tech;
                  the visible readout lives on the docked card. */}
                <p className="visually-hidden" data-testid="hud-selected">
                  {selected?.name ?? t("common.none")}
                </p>
                <p className="visually-hidden" data-testid="hud-controls">
                  {t("hud.controls")}
                </p>

                <dl className="field-readout__line">
                  <div>
                    <dt>{t("hud.tempo")}</dt>
                    <dd data-testid="hud-actor">{actor?.name ?? t("common.none")}</dd>
                  </div>
                  <div>
                    <dt>{t("hud.phase")}</dt>
                    <dd data-testid="hud-phase">{controller.phase}</dd>
                  </div>
                  <div>
                    <dt>{t("hud.cursor")}</dt>
                    <dd data-testid="hud-cursor">{cursorLabel}</dd>
                  </div>
                  <div className="field-readout__tile">
                    <dt>{t("hud.tile")}</dt>
                    <dd data-testid="hud-tile">{tileSummary}</dd>
                  </div>
                </dl>

                {/* T220 — the numbers a player does not need every glance live
                  behind one disclosure, and each carries its own one-line
                  explanation. That replaces the ten `?` triggers the strip used
                  to carry (a wall of question marks) and the glossary bubble
                  they opened (a panel over the field). */}
                <details className="field-readout__details">
                  <summary data-testid="hud-more">{t("hud.more")}</summary>
                  <dl className="field-readout__more">
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.moveRange")}</span>
                        <dd data-testid="hud-move-range">
                          {t("common.tiles", { count: controller.moveRange.length })}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-move-range">{t("hud.help.moveRange")}</small>
                    </div>
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.plannedMarch")}</span>
                        <dd data-testid="hud-path">
                          {controller.pendingPath === null
                            ? t("common.none")
                            : t("common.tiles", { count: controller.pendingPath.length })}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-planned-march">
                        {t("hud.help.plannedMarch")}
                      </small>
                    </div>
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.targetReach")}</span>
                        <dd data-testid="hud-target-range">
                          {t("common.tiles", { count: targetRangeTiles.length })}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-target-reach">{t("hud.help.targetReach")}</small>
                    </div>
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.area")}</span>
                        <dd data-testid="hud-target-area">
                          {t("common.tiles", { count: targeting.areaTiles.length })}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-area">{t("hud.help.area")}</small>
                    </div>
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.dangerZone")}</span>
                        <dd data-testid="hud-danger-zone">
                          {t("common.tiles", { count: targeting.danger.length })}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-danger-zone">{t("hud.help.dangerZone")}</small>
                    </div>
                    <div className="field-readout__more-row">
                      <dt>
                        <span>{t("hud.elevation")}</span>
                        <dd data-testid="hud-elevation">
                          {formatElevation(targeting.elevation, t)}
                        </dd>
                      </dt>
                      <small data-testid="hud-help-elevation">{t("hud.help.elevation")}</small>
                    </div>
                  </dl>
                </details>

                {/* T220 — one deliberate `?`, explaining the readout line
                  itself. It stays short, so its bubble sits above the strip
                  instead of over the field. */}
                <InfoTip
                  testId="hud-help"
                  side="top"
                  title={t("tip.moreInfo")}
                  label={<p className="tip__text">{t("hud.help.line")}</p>}
                />

                {controller.lastRejection !== null && (
                  <p className="rejection" data-testid="hud-rejection">
                    {controller.lastRejection.message}
                  </p>
                )}
              </section>
              {/* T178 — the Honour commitment, shown while a Volley is aimed. It
                sits outside the Orders band because aiming (`target`) hides the
                orders list, and this is the one control the aim still needs. */}
              {controller.pendingKind === "volley" && (
                <section
                  className="command-band"
                  data-testid="volley-honour"
                  aria-label={t("hud.volleyHonour")}
                >
                  <h3 className="command-band__title">{t("hud.volleyHonour")}</h3>
                  <div className="command-band__footer">
                    <Tooltip
                      side="top"
                      bubbleTestId="volley-honour-help"
                      label={t("hud.help.volleyHonour")}
                    >
                      <strong data-testid="volley-honour-value">{controller.pendingHonour}</strong>
                    </Tooltip>
                    <button
                      type="button"
                      className="action-menu__button"
                      data-testid="volley-honour-less"
                      aria-label={t("hud.volleyHonourLess")}
                      onClick={() =>
                        applyController(
                          setVolleyHonour(
                            controllerRef.current,
                            controllerRef.current.pendingHonour - 1,
                          ),
                        )
                      }
                    >
                      <span className="action-menu__name">−</span>
                    </button>
                    <button
                      type="button"
                      className="action-menu__button"
                      data-testid="volley-honour-more"
                      aria-label={t("hud.volleyHonourMore")}
                      onClick={() =>
                        applyController(
                          setVolleyHonour(
                            controllerRef.current,
                            controllerRef.current.pendingHonour + 1,
                          ),
                        )
                      }
                    >
                      <span className="action-menu__name">+</span>
                    </button>
                  </div>
                </section>
              )}
              {/* T220 — aiming has its own band. While an order is being aimed
                  the Orders list is irrelevant (the tray is hidden too), so the
                  band states what is being aimed and how to commit or back out.
                  Without it the aiming state was a bare cursor and a forecast. */}
              {(controller.phase === "target" || controller.phase === "confirm") && (
                <section className="command-band command-band--aim" data-testid="aim-band">
                  <h3 className="command-band__title">
                    {t("hud.aimHeading", {
                      ability: abilityLabel(controller.pendingActionId ?? ""),
                    })}
                  </h3>
                  <p className="command-band__hint">{t("hud.aimHint")}</p>
                  <div className="command-band__footer">
                    <Tooltip side="top" label={t("hud.aimHint")}>
                      <button
                        type="button"
                        className="action-menu__button"
                        data-testid="aim-cancel"
                        onClick={() => applyController(cancel(controllerRef.current))}
                      >
                        <span className="action-menu__name">{t("common.cancel")}</span>
                        <span className="action-menu__cost">Esc</span>
                      </button>
                    </Tooltip>
                    <Tooltip side="top" label={t("hud.aimHint")}>
                      <button
                        type="button"
                        className="action-menu__button command-band__end-turn"
                        data-testid="aim-confirm"
                        onClick={() => applyController(confirmOrder(controllerRef.current))}
                      >
                        <span className="action-menu__name">{t("common.confirm")}</span>
                        <span className="action-menu__cost">Enter</span>
                      </button>
                    </Tooltip>
                  </div>
                </section>
              )}
              {canEndTurn(controller) && (
                <section
                  className="command-band"
                  data-testid="action-menu"
                  aria-label={t("hud.ordersLabel")}
                >
                  <h3 className="command-band__title">{t("hud.ordersHeading")}</h3>
                  <p className="command-band__hint" data-testid="command-band-loop">
                    {t("hud.loopHint")}
                  </p>
                  {/* T214 — one family of orders at a time. T177–T191 added four
                    families to a band designed for one, and each arrived as
                    another stacked section; stacked, they covered the field. The
                    strip lists only the families this battle actually has, so a
                    soldier with no Volley never sees the tab. */}
                  {availableOrderTabs.length > 1 && (
                    <div
                      className="command-band__tabs"
                      role="tablist"
                      aria-label={t("hud.orderTabsLabel")}
                      data-testid="order-tabs"
                    >
                      {availableOrderTabs.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          className={
                            tab.id === activeOrderTab
                              ? "command-band__tab is-active"
                              : "command-band__tab"
                          }
                          data-testid={`order-tab-${tab.id}`}
                          aria-selected={tab.id === activeOrderTab}
                          onClick={() => setOrderTab(tab.id)}
                        >
                          {t(tab.labelKey)}
                          <span className="command-band__tab-count">{tab.count}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <ul className="command-band__list" role="tabpanel">
                    {activeOrderTab === "actions" &&
                      controller.actions.map((option) => (
                        <li key={option.id}>
                          <Tooltip
                            side="top"
                            bubbleTestId={`order-info-${option.id}`}
                            label={<AbilityInfo abilityId={option.id} spec={option.spec} />}
                          >
                            <button
                              type="button"
                              className="action-menu__button"
                              data-testid={`action-${option.id}`}
                              data-affordable={option.affordable}
                              disabled={!option.affordable}
                              onMouseEnter={() => setPreviewActionId(option.id)}
                              onMouseLeave={() =>
                                setPreviewActionId((current) =>
                                  current === option.id ? null : current,
                                )
                              }
                              onFocus={() => setPreviewActionId(option.id)}
                              onBlur={() =>
                                setPreviewActionId((current) =>
                                  current === option.id ? null : current,
                                )
                              }
                              onClick={() =>
                                applyController(chooseAction(controllerRef.current, option.id))
                              }
                            >
                              <span className="action-menu__name">
                                {findAbility(option.id)?.name ?? abilityLabel(option.id)}
                              </span>
                              <span className="action-menu__cost">
                                {t("hud.elanCost", { amount: option.spec.mpCost })}
                              </span>
                            </button>
                          </Tooltip>
                        </li>
                      ))}

                    {activeOrderTab === "volleys" &&
                      controller.volleys.map((option) => (
                        <li key={option.id}>
                          <Tooltip
                            side="top"
                            bubbleTestId={`volley-info-${option.id}`}
                            label={t("hud.help.volley")}
                          >
                            <button
                              type="button"
                              className="action-menu__button"
                              data-testid={`volley-${option.id}`}
                              data-affordable={option.affordable}
                              disabled={!option.affordable}
                              onClick={() =>
                                applyController(chooseVolley(controllerRef.current, option.id))
                              }
                            >
                              <span className="action-menu__name">
                                {findAbility(option.id)?.name ?? abilityLabel(option.id)}
                              </span>
                              <span className="action-menu__cost">
                                {option.affordable
                                  ? t("hud.volleyCost", { amount: 1 })
                                  : t("hud.volleyNoHonour")}
                              </span>
                            </button>
                          </Tooltip>
                        </li>
                      ))}

                    {activeOrderTab === "orders" &&
                      controller.generalOrders.map((option) => (
                        <li key={option.id}>
                          <Tooltip
                            side="top"
                            bubbleTestId={`general-order-info-${option.id}`}
                            label={<p>{option.description}</p>}
                          >
                            <button
                              type="button"
                              className="action-menu__button"
                              data-testid={`general-order-${option.id}`}
                              data-playable={option.refusal === null}
                              disabled={option.refusal !== null}
                              onClick={() =>
                                applyController(
                                  invokeGeneralOrderById(controllerRef.current, option.id),
                                )
                              }
                            >
                              <span className="action-menu__name">{option.name}</span>
                              <span className="action-menu__cost">
                                {option.refusal === null
                                  ? t("hud.generalOrderUses", {
                                      remaining: option.remaining,
                                      uses: option.uses,
                                    })
                                  : t("hud.generalOrderRefused")}
                              </span>
                            </button>
                          </Tooltip>
                        </li>
                      ))}

                    {activeOrderTab === "cards" &&
                      controller.orderCards.map((option) => (
                        <li key={`${option.card.kind}-${option.index}`}>
                          <Tooltip
                            side="top"
                            bubbleTestId={`order-card-info-${option.index}`}
                            label={<p>{option.description}</p>}
                          >
                            <button
                              type="button"
                              className="action-menu__button"
                              data-testid={`order-card-${option.index}`}
                              data-kind={option.card.kind}
                              data-playable={option.refusal === null}
                              disabled={option.refusal !== null}
                              onClick={() =>
                                applyController(
                                  chooseOrderCard(controllerRef.current, option.index),
                                )
                              }
                            >
                              <span className="action-menu__name">{option.name}</span>
                              <span className="action-menu__cost">
                                {option.refusal === null
                                  ? t(
                                      option.card.kind === "standingOrder"
                                        ? "hud.orderCardPosts"
                                        : "hud.orderCardStrikes",
                                    )
                                  : t("hud.orderCardRefused")}
                              </span>
                            </button>
                          </Tooltip>
                        </li>
                      ))}

                    {activeOrderTab === "sortie" &&
                      controller.guardSorties.map((option) => (
                        <li key={option.id}>
                          <Tooltip
                            side="top"
                            bubbleTestId={`guard-sortie-info-${option.id}`}
                            label={t("hud.help.guardSortie")}
                          >
                            <button
                              type="button"
                              className="action-menu__button"
                              data-testid={`guard-sortie-${option.id}`}
                              data-affordable={option.affordable && option.unlocked}
                              disabled={!option.affordable || !option.unlocked}
                              onClick={() =>
                                applyController(chooseGuardSortie(controllerRef.current, option.id))
                              }
                            >
                              <span className="action-menu__name">{option.name}</span>
                              <span className="action-menu__cost">
                                {!option.unlocked
                                  ? t("hud.guardSortieLocked")
                                  : option.affordable
                                    ? t("hud.guardSortieCost", { amount: GUARD_SORTIE_COST })
                                    : t("hud.guardSortieShort", {
                                        amount: GUARD_SORTIE_COST - option.honourHave,
                                      })}
                              </span>
                            </button>
                          </Tooltip>
                        </li>
                      ))}
                  </ul>

                  {/* T140 — End Turn is an explicit `wait`, distinct from the
                    campaign Hold/Braced order. It stays available after a
                    march and when no action is affordable, so a soldier can
                    always pass without a synthetic move or a bundled order. */}
                  <div className="command-band__footer">
                    <Tooltip side="top" bubbleTestId="end-turn-help" label={t("hud.help.endTurn")}>
                      <button
                        type="button"
                        className="action-menu__button command-band__end-turn"
                        data-testid="end-turn"
                        aria-keyshortcuts="T"
                        onClick={() => applyController(waitOrder(controllerRef.current))}
                      >
                        <span className="action-menu__name">{t("hud.endTurn")}</span>
                        <span className="action-menu__cost">{t("hud.endTurnHint")}</span>
                      </button>
                    </Tooltip>
                  </div>
                </section>
              )}
            </div>

            <div className="field-dock__aside field-dock__aside--right">
              {/* T145/T220 — the terrain inspector, docked opposite the
                    soldier card so it never covers the tile it describes. The
                    long description lives in the `hud-tile` readout; the card
                    carries the name, the numbers and the flags. While an order
                    is being aimed the forecast owns the target, so the card
                    steps aside. */}
              {tileInfo !== null && forecast === null && <TileCard info={tileInfo} />}
            </div>

            <div className="field-dock__row">
              <TempoTray
                battle={controller.battle}
                onSelect={(unitId) => {
                  const unit = controllerRef.current.battle.units.find((u) => u.id === unitId);
                  if (unit !== undefined) {
                    applyController(setCursor(controllerRef.current, unit.at));
                  }
                }}
              />
            </div>
          </div>
        )}

        {view === "battle" && tutorialActive && (
          <Tutorial
            controller={controller}
            onClose={() => {
              setTutorialActive(false);
              // T210 — the first run is remembered on the save, so the exercise
              // is offered once.
              setCampaign((current) => markFirstRunTutorialSeen(current));
            }}
          />
        )}

        {/* T221 — the drill square is the current task while it is open, so the
            campaign's own order card steps behind it rather than showing through
            from the same corner. */}
        {view === "battle" &&
          campaign.contractId !== null &&
          campaign.result === null &&
          !tutorialActive && (
            <section
              className="campaign-action"
              data-testid="campaign-battle"
              aria-label={t("contract.battle.label")}
            >
              <p className="kicker">{t("contract.battle.label")}</p>
              <h2 data-testid="campaign-contract">{activeContractName(campaign)}</h2>
              <p className="muted" data-testid="campaign-objective">
                {t("contract.battle.objectiveLabel")}:{" "}
                {objectiveLabel(controller.battle.objective?.objective, t)}
              </p>
              <div className="campaign-action__buttons">
                <button
                  type="button"
                  className="button"
                  data-testid="campaign-hold"
                  disabled={actor === null || actor.side !== "company" || isOutOfAction(actor)}
                  onClick={() => {
                    const current = controllerRef.current;
                    const actorId = current.battle.currentActorId;
                    if (actorId === null) return;
                    applyController(holdOrder(selectUnit(current, actorId)));
                  }}
                >
                  {t("contract.battle.hold")}
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  data-testid="campaign-resolve"
                  onClick={resolveCampaign}
                >
                  {t("contract.battle.resolve")}
                </button>
              </div>
            </section>
          )}

        {campaign.result !== null && (
          <section
            className="campaign-result"
            data-testid="campaign-result"
            role="dialog"
            aria-label={t("contract.result.label")}
          >
            <p className="kicker">{t("contract.result.label")}</p>
            <h2 data-testid="campaign-result-contract">{campaign.result.contractName}</h2>
            <p
              className={
                campaign.result.victory
                  ? "campaign-result__outcome is-victory"
                  : "campaign-result__outcome is-defeat"
              }
              data-testid="campaign-result-outcome"
            >
              {outcomeLabel(campaign.result.outcome, t)}
            </p>
            <dl className="campaign-result__stats">
              <div>
                <dt>{t("common.day")}</dt>
                <dd data-testid="campaign-result-day">
                  {t("contract.result.day", {
                    before: campaign.result.dayBefore,
                    after: campaign.result.dayAfter,
                  })}
                </dd>
              </div>
              <div>
                <dt>{t("common.crowns")}</dt>
                <dd data-testid="campaign-result-crowns">
                  {t("contract.result.crowns", {
                    before: campaign.result.crownsBefore,
                    after: campaign.result.crownsAfter,
                  })}
                </dd>
              </div>
              <div>
                <dt>{t("common.honours")}</dt>
                <dd data-testid="campaign-result-honours">
                  {t("contract.result.honours", {
                    before: campaign.result.honoursBefore,
                    after: campaign.result.honoursAfter,
                  })}
                </dd>
              </div>
            </dl>
            {/* T179 — the lawless ground's bill: whoever fell there never gets
                up, and a commander's fall ends the run outright. */}
            {campaign.result.lostIds.length > 0 && (
              <p className="rejection" data-testid="campaign-result-lost">
                {t("contract.result.lost", { count: campaign.result.lostIds.length })}
              </p>
            )}
            {campaign.result.campaignOver && (
              <p className="rejection" data-testid="campaign-result-campaign-over">
                {t("contract.result.campaignOver")}
              </p>
            )}
            <button
              type="button"
              className="button"
              data-testid="campaign-result-dismiss"
              onClick={dismissResult}
            >
              {t("contract.result.dismiss")}
            </button>
          </section>
        )}

        {/* T193 — the campaign's home screen: what the company is, what the day
            demands, and the one next step. Shown whenever no action is live, so
            the Field is never a commandable board with nothing behind it. */}
        {view === "battle" && !hasLiveAction && !tutorialActive && (
          <section
            className="campaign-briefing"
            data-testid="campaign-briefing"
            aria-label={t("briefing.label")}
          >
            <p className="kicker">{t("briefing.kicker")}</p>
            <h2 data-testid="briefing-company">{campaign.save.company.name}</h2>
            <p className="muted" data-testid="briefing-standing">
              {t("briefing.standing", {
                day: campaign.save.company.theatre.day,
                crowns: campaign.save.company.crowns,
                soldiers: campaign.save.company.roster.length,
                honours: campaign.save.company.honours,
              })}
            </p>
            <p className="muted" data-testid="briefing-posting">
              {t("briefing.posting", { count: dailyArticlesFor(campaign.save).articles.length })}
            </p>
            <p className="muted">{t("briefing.next")}</p>
            <div className="campaign-action__buttons">
              {/* T208/T210 — the first posting a small company can actually fight,
                  offered straight from the briefing so a new war has one step. */}
              {opening !== null && (
                <button
                  type="button"
                  className="button"
                  data-testid="briefing-take-opening"
                  onClick={() => acceptContract(opening)}
                >
                  {t("briefing.takeOpening", { contract: opening.name })}
                </button>
              )}
              <button
                type="button"
                className="button button--ghost"
                data-testid="briefing-to-mess"
                onClick={() => openCamp("mess")}
              >
                {t("briefing.openMess")}
              </button>
              <button
                type="button"
                className="button button--ghost"
                data-testid="briefing-to-camp"
                onClick={() => openCamp("company")}
              >
                {t("briefing.openCamp")}
              </button>
              {/* T202/T212 — starting a fresh war is reachable from the home
                  screen, not only from the camp's Saves list. It replaces the
                  working company and its autosave, so it arms first. */}
              {briefingArmed ? (
                <>
                  <button
                    type="button"
                    className="button"
                    data-testid="briefing-new-campaign-yes"
                    onClick={beginNewCampaign}
                  >
                    {t("briefing.newCampaignYes")}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost"
                    data-testid="briefing-new-campaign-no"
                    onClick={() => setBriefingArmed(false)}
                  >
                    {t("briefing.newCampaignNo")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button button--ghost"
                  data-testid="briefing-new-campaign"
                  onClick={() => setBriefingArmed(true)}
                >
                  {t("briefing.newCampaign")}
                </button>
              )}
            </div>
            {briefingArmed && (
              <p className="muted" data-testid="briefing-new-campaign-hint">
                {t("briefing.newCampaignHint")}
              </p>
            )}
          </section>
        )}

        {view === "battle" && fieldMode === "demo" && controller.battle.phase !== "finished" && (
          <section
            className="campaign-action"
            data-testid="demo-battle"
            aria-label={t("demo.label")}
          >
            <p className="kicker">{t("demo.label")}</p>
            <h2 data-testid="demo-name">{DEMO_NAME}</h2>
            <p className="muted" data-testid="demo-objective">
              {t("contract.battle.objectiveLabel")}:{" "}
              {objectiveLabel(controller.battle.objective?.objective, t)}
            </p>
            <div className="campaign-action__buttons">
              <button
                type="button"
                className="button button--ghost"
                data-testid="demo-resolve"
                onClick={resolveDemo}
              >
                {t("contract.battle.resolve")}
              </button>
            </div>
          </section>
        )}

        {view === "battle" &&
          fieldMode === "skirmish" &&
          controller.battle.phase !== "finished" && (
            <section
              className="campaign-action"
              data-testid="skirmish-battle"
              aria-label={t("skirmish.label")}
            >
              <p className="kicker">{t("skirmish.label")}</p>
              <h2 data-testid="skirmish-name">{SKIRMISH_NAME}</h2>
              <p className="muted" data-testid="skirmish-objective">
                {t("contract.battle.objectiveLabel")}:{" "}
                {objectiveLabel(controller.battle.objective?.objective, t)}
              </p>
              <div className="campaign-action__buttons">
                <button
                  type="button"
                  className="button button--ghost"
                  data-testid="skirmish-resolve"
                  onClick={resolveSkirmish}
                >
                  {t("contract.battle.resolve")}
                </button>
              </div>
            </section>
          )}

        {view === "battle" && fieldMode === "demo" && controller.battle.phase === "finished" && (
          <section
            className="campaign-result"
            data-testid="demo-result"
            role="dialog"
            aria-label={t("demo.resultLabel")}
          >
            <p className="kicker">{t("demo.resultLabel")}</p>
            <h2 data-testid="demo-result-name">{DEMO_NAME}</h2>
            <p
              className={
                controller.battle.outcome === "companyVictory"
                  ? "campaign-result__outcome is-victory"
                  : "campaign-result__outcome is-defeat"
              }
              data-testid="demo-result-outcome"
            >
              {outcomeLabel(controller.battle.outcome ?? "draw", t)}
            </p>
            <button
              type="button"
              className="button"
              data-testid="demo-result-restart"
              onClick={startDemo}
            >
              {t("demo.restart")}
            </button>
          </section>
        )}

        {fieldMode === "skirmish" && controller.battle.phase === "finished" && (
          <section
            className="campaign-result"
            data-testid="skirmish-result"
            role="dialog"
            aria-label={t("skirmish.resultLabel")}
          >
            <p className="kicker">{t("skirmish.resultLabel")}</p>
            <h2 data-testid="skirmish-result-name">{SKIRMISH_NAME}</h2>
            <p
              className={
                controller.battle.outcome === "companyVictory"
                  ? "campaign-result__outcome is-victory"
                  : "campaign-result__outcome is-defeat"
              }
              data-testid="skirmish-result-outcome"
            >
              {outcomeLabel(controller.battle.outcome ?? "draw", t)}
            </p>
            <button
              type="button"
              className="button"
              data-testid="skirmish-result-restart"
              onClick={startSkirmish}
            >
              {t("skirmish.restart")}
            </button>
          </section>
        )}

        {/* T187 — the camp roll is the **campaign** company: the same soldiers,
            kit, posts and Commissions the Field will deploy, so the treasury and
            the medals a player sees here are the ones that matter. */}
        {view === "menus" && (
          <Menus
            key={campScreen}
            initialScreen={campScreen}
            company={campaign.save.company}
            soldiers={campaign.save.company.roster.map(menuSoldierFromMember)}
            chapter={campaignChapter(campaign.save)}
            concluded={isCampaignConcluded(campaign.save)}
            onClose={() => setView("battle")}
            onCommission={(unitId) => setCampaign((current) => commissionSoldier(current, unitId))}
            recruitingOffers={recruitingOffers(campaign)}
            onRecruit={(reserveId) => setCampaign((current) => recruitReserve(current, reserveId))}
            onRosterChange={(member) =>
              setCampaign((current) => updateRosterMember(current, member))
            }
            onTrade={(depot, itemId, direction) =>
              setCampaign((current) => tradeKit(current, depot, itemId, direction))
            }
            onPlaceMarker={(marker, at) =>
              setCampaign((current) => placeCampaignMarker(current, marker, at))
            }
            onTravel={(regionId) => setCampaign((current) => marchToRegion(current, regionId))}
            onMarch={(regionId) =>
              setCampaign((current) => marchToRegion(current, asRegionId(regionId)))
            }
            onHunt={(at) => setCampaign((current) => huntCampaignTreasure(current, at))}
            onAcceptContract={acceptContract}
            onScenario={openScenario}
            campaignSave={campaign.save}
            onCampaignSaveChange={restoreSavedCampaign}
            onNewCampaign={beginNewCampaign}
          />
        )}
        {view === "settings" && <Settings />}
        {view === "lobby" && <LobbyScreen />}
        {view === "guide" && <Guide onClose={() => setView("battle")} />}
      </main>
    </div>
  );
}
