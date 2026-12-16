/**
 * Menu suite (T084) — the out-of-battle **orders hub** that ties every camp
 * screen together (mapping §10): the main menu, the **company** roll, the
 * **post** (barracks) screen, the **equipment** and **abilities** ledgers, the
 * **depot**, the officers' **mess** and the **campaign map**.
 *
 * FFTA's between-battles loop is a ring of menus: a clan roster, a job screen
 * per unit, an ability list, a shop, a pub and the world map. This module is
 * that ring for Tactica. It is deliberately a *presentation* router:
 *
 * - It owns only the **screen state** (which camp menu is open) and the
 *   **selected soldier**, plus the local, immutable soldier records the demo
 *   company is built from.
 * - Every rule it draws (post unlocks, kit legality, drill progress, economy,
 *   contracts, map placement) lives in `src/data/` and `src/engine/`; the suite
 *   never hard-codes a balance number.
 * - It re-uses the already-authored screens — {@link PostScreen} (T052),
 *   {@link Depot} (T075), {@link Mess} (T071) and {@link CampaignMap} (T073) —
 *   and fills the gaps FFTA fills with a roster, an equip screen and an
 *   ability list.
 *
 * ## Menus
 *
 * | Screen          | FFTA equivalent       | Backing data                              |
 * | --------------- | --------------------- | ----------------------------------------- |
 * | `main`          | castle / camp hub     | —                                         |
 * | `company`       | clan roster           | `engine/company` + `src/data/posts`       |
 * | `post`          | job change            | {@link PostScreen}, `engine/progression`  |
 * | `equipment`     | equip                 | `src/data/equipment`, `engine/unit`       |
 * | `abilities`     | ability list          | `LearnedAbility`, kit `teaches`           |
 * | `depot`         | shop                  | {@link Depot}                             |
 * | `mess`          | pub                   | {@link Mess}                              |
 * | `campaign-map`  | world map             | {@link CampaignMap}                       |
 *
 * ## Contract (`agents.md` §2, §7, §9)
 *
 * - **Presentation only, at the edge.** All campaign/battle simulation stays in
 *   the pure engine; equipment changes go through the immutable `withEquipment`
 *   helper and post changes through `PostScreen`'s callback. Nothing here reads
 *   the clock or `Math.random`.
 * - **Data-driven.** Names, stats, kit and drill costs come from `src/data/`;
 *   no item or post name is hard-coded in the render path.
 * - **Prototype scaffolding.** The demo company, its roster and its drill
 *   ledger stand in until the save/roster layer (T100/T101) supplies real ones.
 *   Ability *display* names are looked up from the kit that teaches them; the
 *   full ability collection is T089.
 *
 * Reference: mapping §10 (camp menu ring) and
 * `docs/wiki/pages/Final_Fantasy_Tactics_Advance_jobs.md` (job / ability / equip
 * screens).
 */

import { useMemo, useState } from "react";

import {
  equipmentForSlot,
  getEquipment,
  isEquipmentKey,
  type EquipmentKey,
} from "../data/equipment";
import { getPost, isPostKey, type MasteredByPost, type PostKey } from "../data/posts";
import {
  EQUIP_SLOTS,
  type EquipmentDef,
  type EquipSlot,
  type PostDef,
  type PowerKey,
  type StatBlock,
} from "../data/schema";
import {
  COMMISSION_HONOUR_COST,
  createCompany,
  isCommissioned,
  type Company,
  type RecruitBlocker,
  type RosterMemberInit,
} from "../engine/company";
import { coord } from "../engine/grid";
import {
  asCompanyId,
  asEquipmentId,
  asPostId,
  asRegionId,
  asSkillsetId,
  asUnitId,
  type EquipmentId,
  type UnitId,
} from "../engine/ids";
import {
  ABILITY_SLOT_KEYS,
  attachedPostOf,
  canEquipItem,
  createPostAssignment,
  deriveMemberStats,
  derivePostStats,
  primaryPostOf,
  type AbilitySlot,
  type PostAssignment,
} from "../engine/progression/posts";
import { createUnit, withEquipment, type Unit } from "../engine/unit";
import { useTranslation, type MessageKey, type Translator } from "../i18n";
import { abilityLabel } from "./unitLabels";
import { SCENARIO_ENTRIES } from "./menuRoll";

import { CampaignMap } from "./CampaignMap";
import { Saves } from "./Saves";
import type { ContractDef } from "../data/schema";
import type { CampaignSave } from "../persist/campaign";
import type { RecruitingOffer } from "../app/campaignController";
import type { CampaignMarker } from "../engine/campaignMap";
import type { Coord } from "../engine/grid";
import type { RegionId } from "../engine/ids";
import { Depot } from "./Depot";
import type { Depot as DepotDef } from "../engine/depot";
import { Mess } from "./Mess";
import { PostScreen, type DrillProgress, type PostScreenSoldier } from "./PostScreen";

/* --------------------------------------------------------------------------
 * Screen model
 * ------------------------------------------------------------------------ */

/**
 * The **soldier sheet** tabs: everything that belongs to one soldier.
 *
 * Post, kit and drill are the same question — "who is this soldier and what do
 * they carry?" — so they share one sheet instead of three top-level screens a
 * player has to re-select a soldier in (T224).
 */
const SOLDIER_TABS = ["post", "equipment", "abilities"] as const;
export type SoldierTab = (typeof SOLDIER_TABS)[number];

/** Every camp destination. Soldier tabs are addressable but live in the sheet. */
const MENU_SCREENS = [
  ...SOLDIER_TABS,
  "company",
  "mess",
  "campaign-map",
  "depot",
  "saves",
  "scenarios",
] as const;
export type MenuScreen = (typeof MENU_SCREENS)[number];

/** `true` for a tab of the soldier sheet. */
function isSoldierTab(screen: string): screen is SoldierTab {
  return (SOLDIER_TABS as readonly string[]).includes(screen);
}

/**
 * The camp's navigation, in the order a player needs it:
 *
 * - **Company** — the roster, and one soldier's sheet inside it. Character
 *   business stays character-shaped.
 * - **The War** — the garrison's work: contracts, the theatre, the stores.
 * - **Ledger** — housekeeping: saves, and the development sandbox.
 */
interface NavGroup {
  readonly labelKey: MessageKey;
  readonly entries: readonly { readonly screen: MenuScreen; readonly labelKey: MessageKey }[];
}

const NAV_GROUPS: readonly NavGroup[] = [
  {
    labelKey: "menu.group.company",
    entries: [{ screen: "company", labelKey: "menu.company.label" }],
  },
  {
    labelKey: "menu.group.war",
    entries: [
      { screen: "mess", labelKey: "menu.mess.label" },
      { screen: "campaign-map", labelKey: "menu.map.label" },
      { screen: "depot", labelKey: "menu.depot.label" },
    ],
  },
  {
    labelKey: "menu.group.ledger",
    entries: [{ screen: "saves", labelKey: "menu.saves.label" }],
  },
  // Development scenes are not part of the game; they sit last, under their own
  // heading, so nobody mistakes them for a campaign screen.
  {
    labelKey: "menu.group.dev",
    entries: [{ screen: "scenarios", labelKey: "menu.scenarios.label" }],
  },
];

/** `true` for a member of {@link MENU_SCREENS} (used to guard callbacks). */
function isMenuScreen(value: unknown): value is MenuScreen {
  return typeof value === "string" && (MENU_SCREENS as readonly string[]).includes(value);
}

/* --------------------------------------------------------------------------
 * Display labels (presentation only)
 * ------------------------------------------------------------------------ */

const POWER_LABEL_KEYS: Readonly<Record<PowerKey, MessageKey>> = {
  france: "power.france",
  britain: "power.britain",
  prussia: "power.prussia",
  russia: "power.russia",
  austria: "power.austria",
};

/** Why the recruiting office cannot sign a reservist (T225). */
const RECRUIT_BLOCKER_KEYS: Readonly<Record<RecruitBlocker, MessageKey>> = {
  "wrong-region": "menu.recruiting.blocked.wrong-region",
  "roster-full": "menu.recruiting.blocked.roster-full",
  "duplicate-unit": "menu.recruiting.blocked.duplicate-unit",
  "insufficient-crowns": "menu.recruiting.blocked.insufficient-crowns",
  "post-not-available": "menu.recruiting.blocked.post-not-available",
};

const SLOT_LABEL_KEYS: Readonly<Record<EquipSlot, MessageKey>> = {
  weapon: "slot.weapon",
  offhand: "slot.offhand",
  armour: "slot.armour",
  head: "slot.head",
  accessory: "slot.accessory",
};

const ABILITY_SLOT_LABEL_KEYS: Readonly<Record<AbilitySlot, MessageKey>> = {
  reaction: "slot.reaction",
  trait: "slot.trait",
  volley: "slot.volley",
};

/** The nine stat columns a menu shows, in roster order. */
const STAT_COLUMNS: readonly (keyof StatBlock)[] = [
  "hp",
  "mp",
  "atk",
  "def",
  "mag",
  "res",
  "spd",
  "move",
  "jump",
];

const STAT_LABEL_KEYS: Readonly<Record<keyof StatBlock, MessageKey>> = {
  hp: "stat.hp",
  mp: "stat.mp",
  atk: "stat.atk",
  def: "stat.def",
  mag: "stat.mag",
  res: "stat.res",
  spd: "stat.spd",
  move: "stat.move",
  jump: "stat.jump",
};

/**
 * Napoleonic display names for the abilities authored in `src/data/equipment`
 * (`teaches`). This stands in until the ability collection lands (T089); the
 * fallback title-cases the stable id so an unlabelled ability is never blank.
 */

/** Player-facing name for a post id (falls back to the raw id). */
function postLabel(postId: string): string {
  return isPostKey(postId) ? getPost(postId).name : postId;
}

/** Player-facing name for an equipment id (falls back to the raw id). */
function itemLabel(itemId: string): string {
  return isEquipmentKey(itemId) ? getEquipment(itemId).name : itemId;
}

/** A Crowns amount (`250 Crowns`). */
function crownsLabel(amount: number, t: Translator): string {
  return t("common.crownsAmount", { count: amount });
}

/* --------------------------------------------------------------------------
 * Demo company data (prototype scaffolding until T100/T101)
 * ------------------------------------------------------------------------ */

/** One ability's authored Drill progress; names are derived from the id. */
interface DrillSpec {
  readonly abilityId: string;
  readonly postId: PostKey;
  readonly drill: number;
  readonly required: number;
}

/** Authoring input for one demo soldier. */
interface SoldierSpec {
  readonly id: string;
  readonly name: string;
  readonly power: PowerKey;
  readonly postId: PostKey;
  readonly level: number;
  readonly equipment: Partial<Record<EquipSlot, string>>;
  readonly drill: readonly DrillSpec[];
  readonly attachedPostId?: PostKey;
  readonly actionSkillsetId?: string;
}

/** Re-exported presentation type, so the roster mapping can build one (T187). */
export type { DrillProgress };

/** A demo soldier plus the camp-only Drill ledger the menus read. */
export interface MenuSoldier {
  readonly unit: Unit;
  readonly assignment: PostAssignment;
  readonly mastered: MasteredByPost;
  readonly drill: readonly DrillProgress[];
  readonly recruitedOnDay: number;
}

/** Every post the soldier has mastered at least one ability from. */
function masteredFromDrill(drill: readonly DrillProgress[]): MasteredByPost {
  const mastered: Record<string, string[]> = {};
  for (const entry of drill) {
    if (!entry.mastered) continue;
    (mastered[entry.postId] ??= []).push(entry.abilityId);
  }
  return mastered;
}

/** Build one demo soldier from its spec, authoring through engine factories. */
function makeSoldier(spec: SoldierSpec): MenuSoldier {
  const assignment = createPostAssignment({
    primaryPostId: asPostId(spec.postId),
    power: spec.power,
    ...(spec.attachedPostId !== undefined ? { attachedPostId: asPostId(spec.attachedPostId) } : {}),
    ...(spec.actionSkillsetId !== undefined
      ? { actionSkillsetId: asSkillsetId(spec.actionSkillsetId) }
      : {}),
  });

  const equipment = Object.fromEntries(
    Object.entries(spec.equipment).map(([slot, id]) => [slot, asEquipmentId(id)]),
  ) as Partial<Record<EquipSlot, EquipmentId>>;

  const unit = createUnit({
    id: asUnitId(spec.id),
    name: spec.name,
    power: spec.power,
    postId: asPostId(spec.postId),
    level: spec.level,
    at: coord(0, 0),
    stats: derivePostStats({ level: spec.level, assignment }),
    equipment,
  });

  const drill: readonly DrillProgress[] = spec.drill.map((entry) => ({
    abilityId: entry.abilityId,
    abilityName: abilityLabel(entry.abilityId),
    postId: entry.postId,
    drill: entry.drill,
    required: entry.required,
    mastered: entry.drill >= entry.required,
  }));

  return {
    unit,
    assignment,
    mastered: masteredFromDrill(drill),
    drill,
    recruitedOnDay: 1,
  };
}

/**
 * The deterministic demo company the suite opens with. Five soldiers across the
 * great-power schools demonstrate an unlocked post, a locked post, in-progress
 * Drill, a full kit loadout and a shouldered one.
 */
const DEMO_SOLDIERS: readonly MenuSoldier[] = [
  makeSoldier({
    id: "unit-aubry",
    name: "Sgt. Aubry",
    power: "france",
    postId: "fusilier",
    level: 4,
    equipment: {
      weapon: "charleville-musket",
      armour: "line-uniform",
      head: "shako",
      accessory: "pocket-watch",
    },
    attachedPostId: "marksman",
    actionSkillsetId: "marksman-kit",
    drill: [
      { abilityId: "volley-fire", postId: "fusilier", drill: 100, required: 100 },
      { abilityId: "bayonet-charge", postId: "fusilier", drill: 100, required: 100 },
      { abilityId: "range-the-ground", postId: "marksman", drill: 70, required: 70 },
      { abilityId: "aim-vitals", postId: "marksman", drill: 40, required: 150 },
    ],
  }),
  makeSoldier({
    id: "unit-bouvet",
    name: "Cpl. Bouvet",
    power: "france",
    postId: "grenadier",
    level: 4,
    equipment: {
      weapon: "grenadier-broadsword",
      offhand: "pavise-shield",
      armour: "cuirass",
      head: "bearskin",
      accessory: "water-canteen",
    },
    drill: [
      { abilityId: "bayonet-charge", postId: "fusilier", drill: 100, required: 100 },
      { abilityId: "crushing-blow", postId: "grenadier", drill: 60, required: 120 },
    ],
  }),
  makeSoldier({
    id: "unit-okafor",
    name: "Pte. Okafor",
    power: "britain",
    postId: "forager",
    level: 3,
    equipment: {
      weapon: "forester-bow",
      armour: "campaign-shirt",
      head: "forage-cap",
      accessory: "water-canteen",
    },
    drill: [{ abilityId: "quiet-loosing", postId: "forager", drill: 40, required: 60 }],
  }),
  makeSoldier({
    id: "unit-voss",
    name: "Lt. Voss",
    power: "austria",
    postId: "scout",
    level: 3,
    equipment: {
      weapon: "light-carbine",
      armour: "campaign-shirt",
      head: "forage-cap",
      accessory: "spyglass",
    },
    drill: [{ abilityId: "snap-shot", postId: "scout", drill: 90, required: 90 }],
  }),
  makeSoldier({
    id: "unit-duret",
    name: "Cpl. Duret",
    power: "france",
    postId: "chasseur",
    level: 3,
    equipment: {
      weapon: "baker-rifle",
      armour: "campaign-shirt",
      head: "forage-cap",
      accessory: "powder-flask",
    },
    drill: [{ abilityId: "aim-vitals", postId: "chasseur", drill: 150, required: 150 }],
  }),
];

/** The company whose colours the suite flies. */
const DEMO_COMPANY: Company = createCompany({
  id: asCompanyId("company-greycoats"),
  name: "The Greycoats",
  crowns: 1400,
  honours: 3,
  theatre: { day: 12, regionId: asRegionId("sainte-colombe") },
});

/* --------------------------------------------------------------------------
 * Kit helpers (presentation over `src/data/equipment`)
 * ------------------------------------------------------------------------ */

/** Resolve a unit's primary post definition, failing loudly on a bad id. */
function unitPost(unit: Unit): PostDef {
  if (!isPostKey(unit.postId)) {
    throw new RangeError(`unit ${unit.id} holds an unknown post: ${String(unit.postId)}`);
  }
  return getPost(unit.postId);
}

/** Whether a soldier on `assignment` may fill `slot` with `item`. */
function canEquip(unit: Unit, item: EquipmentDef): boolean {
  // The post's kit list is the baseline; `canEquipItem` owns the rule (T051).
  return canEquipItem(unitPost(unit), item, unit.power);
}

/** Every item a soldier may put in `slot`, in canonical authoring order. */
function kitFor(unit: Unit, slot: EquipSlot): readonly EquipmentDef[] {
  return equipmentForSlot(slot).filter((item) => canEquip(unit, item));
}

/**
 * The stat block a soldier fields with, for menu previews.
 *
 * T221 — this is the **same** derivation deployment uses
 * (`deriveMemberStats`), so the barracks cannot promise numbers the battle does
 * not honour. It used to add the kit here and nowhere else.
 */
function statsWithKit(soldier: MenuSoldier): StatBlock {
  return deriveMemberStats({ unit: soldier.unit, assignment: soldier.assignment });
}

/** A short stat-modifier summary for one item (`+8 Steel, +2 Speed`). */
function itemModsSummary(item: EquipmentDef, t: Translator): string {
  const entries: string[] = [];
  for (const key of STAT_COLUMNS) {
    const value = item.stats[key];
    if (value === 0) continue;
    entries.push(`${value > 0 ? "+" : ""}${value} ${t(STAT_LABEL_KEYS[key])}`);
  }
  return entries.length === 0 ? t("common.noStatModifier") : entries.join(", ");
}

/* --------------------------------------------------------------------------
 * Props
 * ------------------------------------------------------------------------ */

/** Props for {@link Menus}. */
export interface MenusProps {
  /** The company whose colours are flown. Defaults to the demo company. */
  readonly company?: Company;
  /** The soldiers on the roll. Defaults to the deterministic demo roster. */
  readonly soldiers?: readonly MenuSoldier[];
  /** The camp menu to open first. Defaults to `"main"`. */
  readonly initialScreen?: MenuScreen;
  /** Called when the player leaves the camp for the battlefield. */
  readonly onClose?: () => void;
  /**
   * Award a **Commission** to a soldier (T183). The campaign shell supplies it
   * so the medal spends a real Regimental Honour; omitted, the roll is a
   * read-only preview.
   */
  readonly onCommission?: (unitId: UnitId) => void;
  /** The reservists the recruiting office can sign (T225). */
  readonly recruitingOffers?: readonly RecruitingOffer[];
  /** Sign a reservist at the recruiting office (T225). */
  readonly onRecruit?: (reserveId: string) => void;
  /** The campaign's story chapter, for the Mess's gating (T194). */
  readonly chapter?: number;
  /** Whether the story is finished, for the Mess's conclusion banner (T194). */
  readonly concluded?: boolean;
  /** Accept a contract from the camp's Mess (T194 — the camp *is* the game). */
  readonly onAcceptContract?: (contract: ContractDef) => void;
  /** Open a sandbox scene (T194). Omitted in a read-only preview. */
  readonly onScenario?: (id: import("./menuRoll").ScenarioId) => void;
  /**
   * The working campaign save, so the camp's Saves screen manages the **real**
   * ledger rather than a preview (T194), and so the Quartermaster trades the
   * campaign's war chest and reserve (T197). Omitted in a preview.
   */
  readonly campaignSave?: CampaignSave;
  /**
   * Trade kit with a depot for the campaign (T197). Omitted, the Quartermaster
   * trades the authored demo company.
   */
  readonly onTrade?: (depot: DepotDef, itemId: string, direction: "buy" | "sell") => void;
  /** Place a Campaign Marker on the campaign map (T198). */
  readonly onPlaceMarker?: (marker: CampaignMarker, at: Coord) => void;
  /** March the company to a placed region (T198). */
  readonly onTravel?: (regionId: RegionId) => void;
  /** March the company to the region a contract is posted in (T206). */
  readonly onMarch?: (regionId: RegionId) => void;
  /** Hunt treasure in a placed slot (T198). */
  readonly onHunt?: (at: Coord) => void;
  /** Restore a save chosen in the camp (T194). */
  readonly onCampaignSaveChange?: (save: CampaignSave) => void;
  /** Begin a brand-new campaign (T202). Omitted in a read-only preview. */
  readonly onNewCampaign?: () => void;
  /**
   * Write a soldier's edited record back to the campaign roster (T196). The camp
   * is the company, so a post or kit change here must reach the Field; omitted,
   * the suite edits its own local copy (the read-only preview).
   */
  readonly onRosterChange?: (member: RosterMemberInit) => void;
}

/* --------------------------------------------------------------------------
 * Presentational sub-views
 * ------------------------------------------------------------------------ */

/** The persistent camp sidebar, shared by every screen in the suite. */
function MenuSidebar({
  screen,
  onNavigate,
  onClose,
}: {
  readonly screen: MenuScreen;
  readonly onNavigate: (screen: MenuScreen) => void;
  readonly onClose?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  /** The sheet tabs belong to Company, so Company stays lit while they are open. */
  const active = isSoldierTab(screen) ? "company" : screen;
  return (
    <nav className="menu-sidebar" aria-label={t("menu.sidebarLabel")}>
      {NAV_GROUPS.map((group) => (
        <div key={group.labelKey} className="menu-sidebar__group">
          <p className="menu-sidebar__label">{t(group.labelKey)}</p>
          <ul>
            {group.entries.map((entry) => (
              <li key={entry.screen}>
                <button
                  type="button"
                  className={active === entry.screen ? "menu-nav is-active" : "menu-nav"}
                  data-testid={`menu-nav-${entry.screen}`}
                  aria-current={active === entry.screen ? "page" : undefined}
                  onClick={() => onNavigate(entry.screen)}
                >
                  <span className="menu-nav__label">{t(entry.labelKey)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {onClose !== undefined && (
        <button
          type="button"
          className="menu-nav menu-nav--field"
          data-testid="menu-nav-field"
          onClick={onClose}
        >
          <span className="menu-nav__kicker">{t("menu.returnKicker")}</span>
          <span className="menu-nav__label">{t("menu.returnToField")}</span>
        </button>
      )}
    </nav>
  );
}

/** The company roll: the roster and the selected soldier's service record. */
function CompanyMenu({
  company,
  soldiers,
  selectedUnitId,
  tab,
  onSelect,
  onTab,
  onCommission,
  onAssignmentChange,
  onEquip,
  recruitingOffers,
  onRecruit,
}: {
  readonly company: Company;
  readonly soldiers: readonly MenuSoldier[];
  readonly selectedUnitId: UnitId | null;
  /** Which sheet tab is open: post, kit or drill. */
  readonly tab: SoldierTab;
  readonly onSelect: (unitId: UnitId) => void;
  readonly onTab: (tab: SoldierTab) => void;
  /**
   * Award a **Commission** (T183). Omitted in the read-only preview, where the
   * camp has no campaign save to spend an Honour from.
   */
  readonly onCommission?: (unitId: UnitId) => void;
  readonly onAssignmentChange: (assignment: PostAssignment) => void;
  readonly onEquip: (slot: EquipSlot, itemId: EquipmentId | null) => void;
  readonly recruitingOffers?: readonly RecruitingOffer[];
  readonly onRecruit?: (reserveId: string) => void;
}) {
  const { t } = useTranslation();
  const selected = soldiers.find((soldier) => soldier.unit.id === selectedUnitId) ?? soldiers[0];
  const stats = selected === undefined ? null : statsWithKit(selected);

  return (
    <section
      className="menu-company"
      data-testid="company-screen"
      aria-label={t("menu.company.label")}
    >
      <header className="menu-panel__header">
        <p className="kicker">{t("menu.companyRoll")}</p>
        <h2>{company.name}</h2>
        <dl className="menu-summary" data-testid="menu-summary">
          <div>
            <dt>{t("common.crowns")}</dt>
            <dd data-testid="menu-summary-crowns">{crownsLabel(company.crowns, t)}</dd>
          </div>
          <div>
            <dt>{t("common.honours")}</dt>
            <dd data-testid="menu-summary-honours">{company.honours}</dd>
          </div>
          <div>
            <dt>{t("common.roster")}</dt>
            <dd data-testid="menu-summary-roster">
              {t("common.soldiers", { count: soldiers.length })}
            </dd>
          </div>
          <div>
            <dt>{t("common.day")}</dt>
            <dd data-testid="menu-summary-day">{company.theatre.day}</dd>
          </div>
        </dl>
      </header>

      <div className="company-layout">
        <ul className="company-roster" data-testid="company-roster">
          {soldiers.map((soldier) => {
            const isActive = soldier.unit.id === selectedUnitId;
            return (
              <li key={soldier.unit.id}>
                <button
                  type="button"
                  className={isActive ? "company-row is-active" : "company-row"}
                  data-testid={`company-soldier-${soldier.unit.id}`}
                  aria-pressed={isActive}
                  onClick={() => onSelect(soldier.unit.id)}
                >
                  <span className="company-row__name">{soldier.unit.name}</span>
                  <span className="company-row__meta">
                    {t("menu.soldierMeta", {
                      power: t(POWER_LABEL_KEYS[soldier.unit.power]),
                      post: postLabel(soldier.unit.postId),
                      level: soldier.unit.level,
                    })}
                  </span>
                  <span className="company-row__vitals">
                    {t("menu.soldierVitals", {
                      hp: soldier.unit.hp,
                      maxHp: soldier.unit.stats.hp,
                      mp: soldier.unit.mp,
                    })}
                  </span>
                  {isCommissioned(company, soldier.unit.id) && (
                    <span className="company-row__medal" data-testid="company-commissioned">
                      {t("menu.commissioned")}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        {selected !== undefined && stats !== null && (
          <div className="company-sheet" data-testid="company-detail">
            <header className="company-sheet__head">
              <div>
                <h3 data-testid="company-selected-name">{selected.unit.name}</h3>
                <p className="muted">
                  {t(POWER_LABEL_KEYS[selected.unit.power])} ·{" "}
                  {primaryPostOf(selected.assignment).name} {t("common.level")}{" "}
                  {selected.unit.level}
                  {attachedPostOf(selected.assignment) !== null
                    ? ` · ${t("posts.attached")} ${attachedPostOf(selected.assignment)?.name ?? ""}`
                    : ""}
                </p>
              </div>
              {isCommissioned(company, selected.unit.id) && (
                <span className="company-sheet__medal" data-testid="company-commissioned">
                  {t("menu.commissioned")}
                </span>
              )}
            </header>

            <dl className="company-stats" data-testid="company-stats">
              {STAT_COLUMNS.map((key) => (
                <div key={key}>
                  <dt>{t(STAT_LABEL_KEYS[key])}</dt>
                  <dd data-testid={`company-stat-${key}`}>{stats[key]}</dd>
                </div>
              ))}
            </dl>

            {/* A one-line kit summary: what they carry, at a glance, before the
                Kit tab is opened. */}
            <ul className="company-kit" data-testid="company-kit">
              {EQUIP_SLOTS.map((slot) => {
                const itemId = selected.unit.equipment[slot];
                return (
                  <li key={slot} data-testid={`company-kit-${slot}`}>
                    <span className="company-kit__slot">{t(SLOT_LABEL_KEYS[slot])}</span>
                    <span className="company-kit__item">
                      {itemId === null ? t("common.none") : itemLabel(itemId)}
                    </span>
                  </li>
                );
              })}
            </ul>

            {/* T224 — the sheet's tabs: the same soldier seen as post, kit and
                drill. They used to be three top-level camp screens, each of
                which began by asking the player to pick a soldier again. */}
            <div className="company-sheet__tabs" role="tablist" aria-label={t("menu.sheet.label")}>
              {SOLDIER_TABS.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry}
                  className={tab === entry ? "company-sheet__tab is-active" : "company-sheet__tab"}
                  data-testid={`soldier-tab-${entry}`}
                  onClick={() => onTab(entry)}
                >
                  {t(
                    entry === "post"
                      ? "menu.sheet.tabPost"
                      : entry === "equipment"
                        ? "menu.sheet.tabKit"
                        : "menu.sheet.tabDrill",
                  )}
                </button>
              ))}
            </div>

            <div className="company-sheet__body" role="tabpanel">
              {tab === "post" && (
                <PostScreen
                  key={selected.unit.id}
                  embedded
                  soldier={toPostScreenSoldier(selected)}
                  onAssignmentChange={onAssignmentChange}
                />
              )}
              {tab === "equipment" && (
                <EquipmentMenu embedded soldier={selected} onEquip={onEquip} />
              )}
              {tab === "abilities" && <AbilitiesMenu embedded soldier={selected} />}
            </div>

            {/* T183 — the hero medal: one Regimental Honour buys a soldier
                immunity from the Red Card for the rest of the campaign. */}
            <footer className="company-sheet__foot">
              <p className="muted" data-testid="company-commission">
                {isCommissioned(company, selected.unit.id)
                  ? t("menu.commissionHeld")
                  : t("menu.commissionNote", { cost: COMMISSION_HONOUR_COST })}
              </p>
              {onCommission !== undefined && !isCommissioned(company, selected.unit.id) && (
                <button
                  type="button"
                  className="button button--ghost"
                  data-testid="company-commission-award"
                  disabled={company.honours < COMMISSION_HONOUR_COST}
                  onClick={() => onCommission(selected.unit.id)}
                >
                  {company.honours < COMMISSION_HONOUR_COST
                    ? t("menu.commissionShort")
                    : t("menu.commissionAward")}
                </button>
              )}
            </footer>
          </div>
        )}
      </div>

      {/* T225 — the reservists the guide promises: authored soldiers (T208)
          signed through the engine's recruiting-office policy. */}
      {recruitingOffers !== undefined && recruitingOffers.length > 0 && (
        <section
          className="recruiting-office"
          data-testid="recruiting-office"
          aria-label={t("menu.recruiting.label")}
        >
          <header className="menu-panel__header is-embedded">
            <p className="kicker">{t("menu.recruiting.kicker")}</p>
            <h3>{t("menu.recruiting.label")}</h3>
            <p className="muted">{t("menu.recruiting.blurb")}</p>
          </header>
          <ul className="recruiting-offers" data-testid="recruiting-offers">
            {recruitingOffers.map((offer) => (
              <li
                key={offer.id}
                className="recruiting-offer"
                data-testid={`recruit-offer-${offer.id}`}
              >
                <div className="recruiting-offer__who">
                  <span className="recruiting-offer__name">{offer.name}</span>
                  <span className="recruiting-offer__meta">
                    {t("menu.soldierMeta", {
                      power: t(POWER_LABEL_KEYS[offer.power]),
                      post: postLabel(offer.postId),
                      level: offer.level,
                    })}
                  </span>
                </div>
                <div className="recruiting-offer__terms">
                  {offer.hired ? (
                    <span
                      className="recruiting-offer__joined"
                      data-testid={`recruit-offer-${offer.id}-joined`}
                    >
                      {t("menu.recruiting.joined")}
                    </span>
                  ) : (
                    <>
                      <span
                        className="recruiting-offer__fee"
                        data-testid={`recruit-offer-${offer.id}-fee`}
                      >
                        {t("menu.recruiting.fee", { crowns: crownsLabel(offer.fee, t) })}
                      </span>
                      {onRecruit !== undefined && (
                        <button
                          type="button"
                          className="button button--ghost"
                          data-testid={`recruit-${offer.id}-hire`}
                          disabled={offer.blockers.length > 0}
                          onClick={() => onRecruit(offer.id)}
                        >
                          {t("menu.recruiting.hire")}
                        </button>
                      )}
                      {offer.blockers.length > 0 && (
                        <p
                          className="muted recruiting-offer__blocker"
                          data-testid={`recruit-offer-${offer.id}-blocker`}
                        >
                          {offer.blockers
                            .map((blocker) => t(RECRUIT_BLOCKER_KEYS[blocker]))
                            .join(" ")}
                        </p>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

/** The equip screen: the five slots and the legal kit for the selected one. */
function EquipmentMenu({
  soldier,
  onEquip,
  embedded = false,
}: {
  readonly soldier: MenuSoldier;
  readonly onEquip: (slot: EquipSlot, itemId: EquipmentId | null) => void;
  /** Inside the soldier sheet, the sheet's own header already names them. */
  readonly embedded?: boolean;
}) {
  const { t } = useTranslation();
  const [openSlot, setOpenSlot] = useState<EquipSlot>("weapon");
  const stats = statsWithKit(soldier);
  const options = useMemo(() => kitFor(soldier.unit, openSlot), [soldier.unit, openSlot]);
  const equippedId = soldier.unit.equipment[openSlot];

  return (
    <section
      className="menu-equipment"
      data-testid="equipment-screen"
      aria-label={t("menu.kit.label")}
    >
      <header className={embedded ? "menu-panel__header is-embedded" : "menu-panel__header"}>
        {!embedded && <h2>{soldier.unit.name}</h2>}
        <p className="muted">
          {primaryPostOf(soldier.assignment).name} {t("menu.mayFill")}{" "}
          {unitPost(soldier.unit).equipSlots.length} {t("menu.slots")}. {t("menu.drillNote")}
        </p>
      </header>

      <div className="equipment-layout">
        <section className="equipment-slots" aria-label={t("menu.equipSlotsLabel")}>
          <h3>{t("common.equipped")}</h3>
          <ul data-testid="equipment-slots">
            {EQUIP_SLOTS.map((slot) => {
              const itemId = soldier.unit.equipment[slot];
              const allowed = unitPost(soldier.unit).equipSlots.includes(slot);
              return (
                <li key={slot}>
                  <button
                    type="button"
                    className={openSlot === slot ? "equipment-slot is-active" : "equipment-slot"}
                    data-testid={`equipment-slot-${slot}`}
                    aria-pressed={openSlot === slot}
                    onClick={() => setOpenSlot(slot)}
                  >
                    <span className="equipment-slot__name">{t(SLOT_LABEL_KEYS[slot])}</span>
                    <span className="equipment-slot__item" data-testid={`equipment-item-${slot}`}>
                      {itemId === null
                        ? allowed
                          ? t("common.empty")
                          : t("common.notCarried")
                        : itemLabel(itemId)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="equipment-options" aria-label={t("menu.availableKitLabel")}>
          <h3>{t("menu.shelfHeading", { slot: t(SLOT_LABEL_KEYS[openSlot]) })}</h3>
          {options.length === 0 ? (
            <p className="muted" data-testid="equipment-no-options">
              {t("menu.mayNotCarry", { item: t(SLOT_LABEL_KEYS[openSlot]).toLowerCase() })}
            </p>
          ) : (
            <ul data-testid={`equipment-options-${openSlot}`}>
              {options.map((item) => {
                const isEquipped = item.id === equippedId;
                const teaches = item.teaches.map((teach) => abilityLabel(teach.abilityId));
                return (
                  <li
                    key={item.id}
                    className={isEquipped ? "equipment-option is-equipped" : "equipment-option"}
                    data-testid={`equipment-option-${openSlot}-${item.id}`}
                  >
                    <div className="equipment-option__head">
                      <span className="equipment-option__name">{item.name}</span>
                      <span className="equipment-option__mods">{itemModsSummary(item, t)}</span>
                    </div>
                    <p className="equipment-option__desc">{item.description}</p>
                    {teaches.length > 0 && (
                      <p className="equipment-option__teaches">
                        {t("menu.teachesLine", {
                          abilities: teaches.join(", "),
                          drill: item.teaches
                            .map((teach) => t("common.drillAmount", { count: teach.ap }))
                            .join(", "),
                        })}
                      </p>
                    )}
                    <div className="equipment-option__actions">
                      <button
                        type="button"
                        className="button"
                        data-testid={`equipment-equip-${openSlot}-${item.id}`}
                        disabled={isEquipped}
                        onClick={() => onEquip(openSlot, asEquipmentId(item.id))}
                      >
                        {isEquipped ? t("common.equipped") : t("common.equip")}
                      </button>
                      {isEquipped && (
                        <button
                          type="button"
                          className="button button--ghost"
                          data-testid={`equipment-clear-${openSlot}`}
                          onClick={() => onEquip(openSlot, null)}
                        >
                          {t("common.unequip")}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="equipment-stats" aria-label={t("menu.fieldedStats")}>
          <h3>{t("menu.fieldedStats")}</h3>
          <dl data-testid="equipment-stats">
            {STAT_COLUMNS.map((key) => (
              <div key={key}>
                <dt>{t(STAT_LABEL_KEYS[key])}</dt>
                <dd data-testid={`equipment-stat-${key}`}>{stats[key]}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </section>
  );
}

/** The ability ledger: Drill progress, kit instruction and the equipped slots. */
function AbilitiesMenu({
  soldier,
  embedded = false,
}: {
  readonly soldier: MenuSoldier;
  /** Inside the soldier sheet, the sheet's own header already names them. */
  readonly embedded?: boolean;
}) {
  const { t } = useTranslation();
  const equipped: EquipmentKey[] = [];
  for (const slot of EQUIP_SLOTS) {
    const itemId = soldier.unit.equipment[slot];
    if (itemId !== null && isEquipmentKey(itemId)) equipped.push(itemId);
  }
  const learnedById = new Map(soldier.drill.map((entry) => [entry.abilityId, entry] as const));

  return (
    <section
      className="menu-abilities"
      data-testid="abilities-screen"
      aria-label={t("menu.drill.label")}
    >
      <header className={embedded ? "menu-panel__header is-embedded" : "menu-panel__header"}>
        {!embedded && <h2>{soldier.unit.name}</h2>}
        <p className="muted">{t("menu.abilitiesNote")}</p>
      </header>

      <div className="abilities-layout">
        <section className="abilities-list" aria-label={t("menu.abilityLedgerLabel")}>
          <h3>{t("menu.skillLedger")}</h3>
          <ul data-testid="ability-list">
            {soldier.drill.map((entry) => (
              <li
                key={entry.abilityId}
                className={entry.mastered ? "ability-row is-mastered" : "ability-row"}
                data-testid={`ability-${entry.abilityId}`}
              >
                <div className="ability-row__head">
                  <span className="ability-row__name">{entry.abilityName}</span>
                  <span className="ability-row__post">{postLabel(entry.postId)}</span>
                </div>
                <progress
                  max={entry.required}
                  value={Math.min(entry.drill, entry.required)}
                  aria-label={`${entry.abilityName} Drill`}
                />
                <div className="ability-row__foot">
                  <span data-testid={`ability-${entry.abilityId}-progress`}>
                    {t("menu.drillFraction", { drill: entry.drill, required: entry.required })}
                  </span>
                  <span data-testid={`ability-${entry.abilityId}-status`}>
                    {entry.mastered ? t("common.mastered") : t("common.inTraining")}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="abilities-kit" aria-label={t("menu.kitInstruction")}>
          <h3>{t("menu.kitInstruction")}</h3>
          {equipped.length === 0 ? (
            <p className="muted">{t("menu.noKit")}</p>
          ) : (
            <ul data-testid="ability-kit">
              {equipped.map((itemId) => {
                const item = getEquipment(itemId);
                return (
                  <li key={itemId} data-testid={`ability-kit-${itemId}`}>
                    <span className="ability-kit__item">{item.name}</span>
                    <ul className="ability-kit__teaches">
                      {item.teaches.map((teach) => {
                        const learned = learnedById.get(teach.abilityId);
                        return (
                          <li key={teach.abilityId}>
                            <span>{abilityLabel(teach.abilityId)}</span>
                            <span>
                              {t("common.drillAmount", { count: teach.ap })} ·{" "}
                              {learned?.mastered === true
                                ? t("common.mastered")
                                : t("common.notYetMastered")}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="abilities-slots" aria-label={t("menu.equippedAbilitiesLabel")}>
          <h3>{t("common.equipped")}</h3>
          <dl data-testid="ability-slots">
            {ABILITY_SLOT_KEYS.map((slot) => {
              const abilityId = soldier.assignment.slots[slot];
              return (
                <div key={slot}>
                  <dt>{t(ABILITY_SLOT_LABEL_KEYS[slot])}</dt>
                  <dd data-testid={`ability-slot-${slot}`}>
                    {abilityId === null ? t("common.none") : abilityLabel(abilityId)}
                  </dd>
                </div>
              );
            })}
          </dl>
        </aside>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * The suite
 * ------------------------------------------------------------------------ */

/**
 * The camp menu suite. Renders the persistent sidebar beside whichever camp
 * menu is open, and hands `PostScreen` the selected soldier so post changes
 * update the roll in place.
 */
export function Menus({
  company = DEMO_COMPANY,
  soldiers: soldiersProp,
  initialScreen = "company",
  onClose,
  onCommission,
  onRosterChange,
  chapter = 1,
  concluded = false,
  onAcceptContract,
  onScenario,
  campaignSave,
  onCampaignSaveChange,
  onNewCampaign,
  onTrade,
  onPlaceMarker,
  onTravel,
  onHunt,
  onMarch,
  recruitingOffers,
  onRecruit,
}: MenusProps) {
  const { t } = useTranslation();
  const previewSoldiers = soldiersProp ?? DEMO_SOLDIERS;
  const [localSoldiers, setLocalSoldiers] = useState<readonly MenuSoldier[]>(previewSoldiers);
  // T225 — with a campaign attached the roster prop is the single source of
  // truth, so a soldier signed at the recruiting office appears at once rather
  // than waiting for a remount. The preview keeps its own local copy.
  const soldiers = onRosterChange === undefined ? localSoldiers : previewSoldiers;
  const [screen, setScreen] = useState<MenuScreen>(initialScreen);
  const [selectedUnitId, setSelectedUnitId] = useState<UnitId | null>(
    previewSoldiers[0]?.unit.id ?? null,
  );

  const selected = soldiers.find((soldier) => soldier.unit.id === selectedUnitId) ?? soldiers[0];

  /**
   * Replace one soldier's record. With a campaign attached (T196) the edit is
   * written straight through to the **roster** the Field deploys, so the camp is
   * no longer a preview: post changes and kit changes survive the next render, a
   * contract and a reload. Without one (the read-only preview) it edits the
   * local copy only.
   */
  const updateSoldier = (unitId: UnitId, update: (soldier: MenuSoldier) => MenuSoldier): void => {
    const next = soldiers.map((soldier) =>
      soldier.unit.id === unitId ? update(soldier) : soldier,
    );
    setLocalSoldiers(next);
    if (onRosterChange === undefined) return;
    const edited = next.find((soldier) => soldier.unit.id === unitId);
    if (edited === undefined) return;
    onRosterChange({
      unit: edited.unit,
      assignment: edited.assignment,
      recruitedOnDay: edited.recruitedOnDay,
    });
  };

  const open = (next: MenuScreen): void => {
    if (isMenuScreen(next)) setScreen(next);
  };

  return (
    <section className="menu-suite" data-testid="menus" aria-label={t("menu.campSuiteLabel")}>
      <MenuSidebar screen={screen} onNavigate={open} onClose={onClose} />

      <div className="menu-content">
        {/* T224 — one destination for the soldier. The sheet's tabs (post, kit,
            drill) are the same character seen from three angles, so they live
            inside one screen instead of three the player must re-select a
            soldier in. A deep link such as `menu-nav-post` lands on the sheet
            with that tab open. */}
        {(screen === "company" || isSoldierTab(screen)) && (
          <CompanyMenu
            company={company}
            soldiers={soldiers}
            selectedUnitId={selectedUnitId}
            tab={isSoldierTab(screen) ? screen : "post"}
            onSelect={(unitId) => setSelectedUnitId(unitId)}
            onTab={open}
            {...(onCommission === undefined ? {} : { onCommission })}
            {...(recruitingOffers === undefined ? {} : { recruitingOffers })}
            {...(onRecruit === undefined ? {} : { onRecruit })}
            onAssignmentChange={(assignment) => {
              if (selected === undefined) return;
              updateSoldier(selected.unit.id, (soldier) => ({ ...soldier, assignment }));
            }}
            onEquip={(slot, itemId) => {
              if (selected === undefined) return;
              updateSoldier(selected.unit.id, (soldier) => ({
                ...soldier,
                unit: withEquipment(soldier.unit, slot, itemId),
              }));
            }}
          />
        )}

        {screen === "depot" && (
          <Depot
            {...(campaignSave === undefined ? {} : { company, inventory: campaignSave.inventory })}
            {...(onTrade === undefined ? {} : { onTrade })}
          />
        )}
        {screen === "mess" && (
          <Mess
            company={company}
            chapter={chapter}
            concluded={concluded}
            {...(campaignSave === undefined
              ? {}
              : { companyRegionId: campaignSave.company.theatre.regionId })}
            {...(onMarch === undefined ? {} : { onMarch })}
            {...(onAcceptContract === undefined ? {} : { onAccept: onAcceptContract })}
          />
        )}
        {screen === "campaign-map" && (
          <CampaignMap
            {...(campaignSave === undefined
              ? {}
              : {
                  company: campaignSave.company,
                  map: campaignSave.map,
                })}
            {...(onPlaceMarker === undefined ? {} : { onPlace: onPlaceMarker })}
            {...(onTravel === undefined ? {} : { onTravel })}
            {...(onHunt === undefined ? {} : { onHunt })}
          />
        )}
        {screen === "saves" && (
          <Saves
            {...(campaignSave === undefined ? {} : { campaign: campaignSave })}
            {...(onCampaignSaveChange === undefined ? {} : { onChange: onCampaignSaveChange })}
            {...(onNewCampaign === undefined ? {} : { onNewCampaign })}
          />
        )}
        {screen === "scenarios" && (
          <section
            className="menu-scenarios"
            data-testid="scenarios-screen"
            aria-label={t("menu.scenarios.label")}
          >
            <header className="menu-panel__header">
              <p className="kicker">{t("menu.scenarios.kicker")}</p>
              <h2>{t("menu.scenarios.label")}</h2>
              <p className="muted">{t("menu.scenarios.blurb")}</p>
            </header>
            <ul className="menu-scenarios__list">
              {SCENARIO_ENTRIES.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className="button button--ghost"
                    data-testid={`scenario-${entry.id}`}
                    onClick={() => onScenario?.(entry.id)}
                    disabled={onScenario === undefined}
                  >
                    {t(entry.labelKey)}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}

/** Project a suite soldier into the {@link PostScreen} view-model. */
function toPostScreenSoldier(soldier: MenuSoldier): PostScreenSoldier {
  return {
    name: soldier.unit.name,
    power: soldier.unit.power,
    level: soldier.unit.level,
    assignment: soldier.assignment,
    mastered: soldier.mastered,
    drill: soldier.drill,
    // T221 — the barracks previews with the soldier's kit and movement, so a
    // post change shows what the camp and the field will actually use.
    unit: soldier.unit,
  };
}
