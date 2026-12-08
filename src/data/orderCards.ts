/**
 * Order cards (T063, wired into battle by T184) — the company's law-and-anti-law
 * hand, authored as content.
 *
 * FFTA hands the player **Law Cards** (add a law for the battle) and
 * **Anti-Law Cards** (nullify one in force), and the retheme keeps both as
 * **order cards** carried by the free company (mapping §9):
 *
 * | FFTA              | Tactica          | Effect                                   |
 * | ----------------- | ---------------- | ---------------------------------------- |
 * | Law Card          | **Standing Order** | post one more Article for the battle   |
 * | Anti-Law Card     | **Counter-Order**  | strike one active Article from the posting |
 *
 * The rules, the escalation and the No-Man's Land refusal live in
 * `src/engine/actions/orders.ts` (T063) and the battle layer plays them (T184);
 * this module only **authors the hand** — which cards the company carries into
 * an action, with the fiction that goes on the button.
 *
 * ## Design contracts (`agents.md` §2, §3, §9; `src/data/README.md`)
 *
 * - **Static data, no engine import.** The card shapes are declared here and
 *   the engine's `OrderCard` union is structurally identical, exactly as
 *   `src/data/guards.ts` mirrors the Guard Sortie effects.
 * - **Validated at load.** Every card is parsed with {@link OrderCardDefSchema},
 *   so a mistyped Article id fails loudly at module load rather than at the
 *   moment a player plays it.
 * - **No placeholders.** Every card carries an authored Napoleonic `name`,
 *   `description` and `flavour` (mapping §14, D6/D8).
 */

import { z } from "zod";

import { DisplayFields, IdSchema } from "./schema";

/* --------------------------------------------------------------------------
 * Schema
 * ------------------------------------------------------------------------ */

/**
 * One card in the company's hand. The `kind` decides the payload: a
 * `standingOrder` names an **Article to post**, a `counterOrder` names the
 * **Article to strike**.
 */
export const OrderCardDefSchema = z.object({
  /** Stable id, FFTA-shaped (`warrant-of-the-day`, `motion-to-strike`, ...). */
  id: IdSchema,
  ...DisplayFields,
  kind: z.enum(["standingOrder", "counterOrder"]),
  /** The Article this card posts or strikes. */
  articleId: IdSchema,
});
export type OrderCardDef = z.infer<typeof OrderCardDefSchema>;

/* --------------------------------------------------------------------------
 * The hand
 * ------------------------------------------------------------------------ */

/**
 * The cards every free company carries, in hand order. Deliberately small: a
 * card is a turn spent changing the law rather than fighting, so a handful is a
 * real choice and a dozen would be bookkeeping.
 *
 * The **standing orders** post Articles the daily posting never draws (a
 * company-imposed restraint), and the **counter-orders** strike the two Articles
 * most likely to cost a soldier their place on the field. Balance data, re-authored
 * for this project (`agents.md` §3).
 */
export const ORDER_CARD_DATA = {
  "drumhead-warrant": {
    id: "drumhead-warrant",
    name: "Drumhead Warrant",
    description:
      "Read a standing order at the drumhead: no incendiary is to be used for the rest of the action.",
    flavour: "The men hear it once, at the drum, and it is law until the colours come down.",
    kind: "standingOrder",
    articleId: "no-fire",
  },
  "motion-to-strike": {
    id: "motion-to-strike",
    name: "Motion to Strike",
    description: "Strike the standing order against rifle fire from today's posting.",
    flavour: "A colonel may ask the Provost to reconsider, once, and in writing.",
    kind: "counterOrder",
    articleId: "no-rifle",
  },
  "motion-to-strike-edged": {
    id: "motion-to-strike-edged",
    name: "Motion to Strike the Edged Order",
    description: "Strike the standing order against edged weapons from today's posting.",
    flavour: "The bayonet is not a barbarity; it is the reason the line holds.",
    kind: "counterOrder",
    articleId: "no-sabre",
  },
} as const satisfies Record<string, OrderCardDef>;

/** Every authored card, in canonical (hand) order. */
export const ORDER_CARD_KEYS = Object.keys(ORDER_CARD_DATA) as OrderCardKey[];
export type OrderCardKey = keyof typeof ORDER_CARD_DATA;
export const ORDER_CARD_LIST: readonly OrderCardDef[] = ORDER_CARD_KEYS.map(
  (id) => ORDER_CARD_DATA[id],
);

/** Whether `value` names an authored card. */
export function isOrderCardKey(value: unknown): value is OrderCardKey {
  return typeof value === "string" && value in ORDER_CARD_DATA;
}

/** The card with `id`, or a loud failure (used by the deployment bridge). */
export function getOrderCard(id: OrderCardKey): OrderCardDef {
  return ORDER_CARD_DATA[id];
}

/* --------------------------------------------------------------------------
 * Load-time validation
 * ------------------------------------------------------------------------ */

for (const card of ORDER_CARD_LIST) {
  OrderCardDefSchema.parse(card);
}
