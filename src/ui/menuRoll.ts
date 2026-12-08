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

/** The post that authors `abilityId`, or `undefined` for shared kit. */
function abilityPostOf(abilityId: string): PostKey | undefined {
  const ability = findAbility(abilityId);
  if (ability === undefined) return undefined;
  const postId = ability.postId;
  return postId !== undefined && isPostKey(postId) ? postId : undefined;
}

/** Group the mastered abilities by the post whose unlock they count toward. */
function masteredFromDrill(drill: readonly DrillProgress[]): MasteredByPost {
  const mastered: Record<string, string[]> = {};
  for (const entry of drill) {
    if (!entry.mastered) continue;
    (mastered[entry.postId] ??= []).push(entry.abilityId);
  }
  return mastered;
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
  const drill: DrillProgress[] = drillProgress(member.unit).map((entry) => ({
    abilityId: entry.abilityId,
    abilityName: abilityLabel(entry.abilityId),
    postId: abilityPostOf(entry.abilityId) ?? (member.assignment.primaryPostId as PostKey),
    drill: entry.drill,
    required: entry.requiredDrill,
    mastered: entry.mastered,
  }));
  return {
    unit: member.unit,
    assignment: member.assignment,
    mastered: masteredFromDrill(drill),
    drill,
    recruitedOnDay: member.recruitedOnDay,
  };
}
