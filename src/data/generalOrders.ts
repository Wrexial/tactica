/**
 * General Orders (T064, wired into battle by T190) — the company's privileges.
 *
 * FFTA reserves its strongest law cards for the **Judgemaster**: an Advanced Law
 * can neutralise a law outright (`docs/wiki/pages/Advanced_Law.md`). The retheme
 * does not put a Judgemaster on the field. Instead the privilege belongs to the
 * **free company**: a Regimental Honour it has earned lets it waive one Article
 * of War for the rest of the battle (mapping §9).
 *
 * ```text
 *   General Orders = Advanced Law (company privilege nullifies one Article)
 * ```
 *
 * The rules live in `src/engine/rules/generalOrders.ts` (T064) and the battle
 * plays them (T190). This module authors the **privileges** — which ones the
 * company holds, what they are called, and how many times a battle allows each.
 *
 * ## How this differs from an order card
 *
 * An **order card** (T184) is played by a soldier and costs their act: the
 * company imposes or strikes an Article by spending a turn on it. A **General
 * Order** is free — it is the company's privilege, not a soldier's action, so it
 * draws on a small per-battle pool and leaves the soldier's turn open. That is
 * the whole point of holding one.
 *
 * ## Design contracts (`agents.md` §2, §3, §9; `src/data/README.md`)
 *
 * - **Static data, no engine import.** The privilege shape is declared here and
 *   the engine's `GeneralOrder` interface is structurally identical.
 * - **Validated at load.** Every privilege is parsed with
 *   {@link GeneralOrderDefSchema}, so a mistyped use count fails at module load.
 * - **No placeholders.** Every privilege carries an authored Napoleonic `name`,
 *   `description` and `flavour` (mapping §14, D6/D8).
 */

import { z } from "zod";

import { DisplayFields, IdSchema } from "./schema";

/* --------------------------------------------------------------------------
 * Schema
 * ------------------------------------------------------------------------ */

export const GeneralOrderDefSchema = z.object({
  /** Stable id, FFTA-shaped (`royal-warrant`, `colonels-discretion`). */
  id: IdSchema,
  ...DisplayFields,
  /** How many Articles this privilege may waive in one battle (default 1). */
  uses: z.number().int().positive().default(1),
});
export type GeneralOrderDef = z.infer<typeof GeneralOrderDefSchema>;

/* --------------------------------------------------------------------------
 * The privileges
 * ------------------------------------------------------------------------ */

/**
 * The privileges a free company may hold, in canonical order.
 *
 * Both waive exactly one Article (the engine's `GeneralOrder` is fixed at one,
 * mapping §9); the difference is how often a battle allows it. Balance data,
 * re-authored for this project (`agents.md` §3).
 */
export const GENERAL_ORDER_DATA = {
  "royal-warrant": {
    id: "royal-warrant",
    name: "Royal Warrant",
    description:
      "A warrant from the crown itself: waive one Article of War for this action. Costs nothing but the privilege, and the soldier may still act.",
    flavour: "A piece of paper with a seal on it, and every provost in the army steps aside.",
    uses: 1,
  },
  "colonels-discretion": {
    id: "colonels-discretion",
    name: "Colonel's Discretion",
    description:
      "The colonel's standing authority to set aside one standing order when the ground demands it. Once per action.",
    flavour: "The book says a colonel may use his judgement. It does not say how often.",
    uses: 1,
  },
} as const satisfies Record<string, GeneralOrderDef>;

/** Every authored privilege, in canonical order. */
export const GENERAL_ORDER_KEYS = Object.keys(GENERAL_ORDER_DATA) as GeneralOrderKey[];
export type GeneralOrderKey = keyof typeof GENERAL_ORDER_DATA;
export const GENERAL_ORDER_LIST: readonly GeneralOrderDef[] = GENERAL_ORDER_KEYS.map(
  (id) => GENERAL_ORDER_DATA[id],
);

/** Whether `value` names an authored privilege. */
export function isGeneralOrderKey(value: unknown): value is GeneralOrderKey {
  return typeof value === "string" && value in GENERAL_ORDER_DATA;
}

/* --------------------------------------------------------------------------
 * Load-time validation
 * ------------------------------------------------------------------------ */

for (const order of GENERAL_ORDER_LIST) {
  GeneralOrderDefSchema.parse(order);
}
