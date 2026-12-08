/**
 * Camp roll from the campaign roster (T187).
 *
 * The camp used to list the authored demo company (`DEMO_SOLDIERS`), so a player
 * saw four strangers beside a real war chest and could not commission their own
 * soldiers. This maps a {@link RosterMember} to the {@link MenuSoldier} the camp
 * screens read, deriving the Drill ledger from the unit's learned abilities, so
 * the roll, the post screen and the Field all describe the same soldier.
 */

import { findAbility } from "../data/abilities";
import { isPostKey, type MasteredByPost, type PostKey } from "../data/posts";
import type { RosterMember } from "../engine/company";
import { drillProgress } from "../engine/progression/drill";
import type { DrillProgress, MenuSoldier } from "./Menus";
import { abilityLabel } from "./unitLabels";
import type { MessageKey } from "../i18n";

/** The post that authors `abilityId`, or `undefined` for shared kit. */
function abilityPostOf(abilityId: string): PostKey | undefined {
  const ability = findAbility(abilityId);
  if (ability === undefined) return undefined;
  const postId = ability.postId;
  return postId !== undefined && isPostKey(postId) ? postId : undefined;
}

/**
 * Build a camp-roll soldier from a **campaign roster member** (T187).
 *
 * The drill ledger is derived from the soldier's equipped kit
 * (`drillProgress`), and each entry is keyed to the post that authors the
 * ability, falling back to the soldier's primary post for shared kit (a Volley,
 * a trait).
 */
export function menuSoldierFromMember(member: RosterMember): MenuSoldier {
  const primary = member.assignment.primaryPostId as PostKey;
  const postOf = (abilityId: string): PostKey => abilityPostOf(abilityId) ?? primary;

  const drill: DrillProgress[] = drillProgress(member.unit).map((entry) => ({
    abilityId: entry.abilityId,
    abilityName: abilityLabel(entry.abilityId),
    postId: postOf(entry.abilityId),
    drill: entry.drill,
    required: entry.requiredDrill,
    mastered: entry.mastered,
  }));

  // T194 — a veteran's record does not vanish when they change weapons: list
  // every ability already learned from kit that is no longer equipped.
  const listed = new Set(drill.map((entry) => entry.abilityId));
  for (const learned of member.unit.abilities) {
    if (listed.has(learned.abilityId)) continue;
    drill.push({
      abilityId: learned.abilityId,
      abilityName: abilityLabel(learned.abilityId),
      postId: postOf(learned.abilityId),
      drill: learned.drill,
      // Nothing records the cost of an unequipped teach, so the banked Drill is
      // its own requirement and the entry reads at its true stage.
      required: Math.max(learned.drill, 1),
      mastered: learned.mastered,
    });
  }

  // Mastery is permanent (T048), so read it from the learned list too.
  const banks: Record<string, string[]> = {};
  for (const entry of drill) {
    if (!entry.mastered) continue;
    (banks[entry.postId] ??= []).push(entry.abilityId);
  }
  for (const learned of member.unit.abilities) {
    if (!learned.mastered) continue;
    const postId = postOf(learned.abilityId);
    const bank = (banks[postId] ??= []);
    if (!bank.includes(learned.abilityId)) bank.push(learned.abilityId);
  }
  const mastered: MasteredByPost = banks;

  return {
    unit: member.unit,
    assignment: member.assignment,
    mastered,
    drill,
    recruitedOnDay: member.recruitedOnDay,
  };
}

/* --------------------------------------------------------------------------
 * Sandbox scenarios (T194)
 *
 * The authored scenes are development tools, so they are listed here and opened
 * from the camp rather than sitting in the game's navigation.
 * ------------------------------------------------------------------------ */

/** The sandbox scenes the camp offers (T194). They are development tools. */
export const SCENARIO_IDS = ["quick-battle", "sandbox", "tutorial", "lobby"] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export const SCENARIO_ENTRIES: readonly {
  readonly id: ScenarioId;
  readonly labelKey: MessageKey;
}[] = [
  { id: "quick-battle", labelKey: "menu.scenarios.quickBattle" },
  { id: "sandbox", labelKey: "menu.scenarios.sandbox" },
  { id: "tutorial", labelKey: "menu.scenarios.tutorial" },
  { id: "lobby", labelKey: "menu.scenarios.lobby" },
];
