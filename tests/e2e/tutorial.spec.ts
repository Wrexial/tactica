import { expect, test } from "@playwright/test";

import { openBattlefield, openScenario } from "./helpers";

/**
 * T110 — tutorial mission (the Drill Square).
 *
 * The authored curriculum lives in `src/data/tutorial.ts` and is unit-tested in
 * `tests/unit/tutorial.test.ts`. This spec drives the whole exercise through the
 * real battlefield: it marches and fires Sgt. Aubry, confirms the Orders Tempo
 * order, acknowledges the Articles of War and collects real Drill from the
 * training kit.
 */

test("teaches move, act, tempo, Articles and Drill in one exercise", async ({ page }) => {
  // No animation lock under reduced motion: the march and the act are separate
  // dispatches (T138/T139), so the act must not race the march's animation.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openBattlefield(page);

  // T193/T194 — the drill square is a scenario: it overlays the authored sandbox
  // board, so open that first and then the exercise on it.
  await openScenario(page, "sandbox");
  await openScenario(page, "tutorial");
  await expect(page.getByTestId("tutorial-panel")).toBeVisible();
  await expect(page.getByTestId("tutorial-title")).toHaveText("The Exercise at Grey Meadow");

  // All five objectives are on the curriculum, in order, and the first
  // incomplete lesson is the march.
  for (const objective of ["move", "act", "tempo", "articles", "drill"]) {
    await expect(page.getByTestId(`tutorial-objective-${objective}`)).toBeVisible();
  }
  await expect(page.getByTestId("tutorial-current-lesson")).toHaveAttribute(
    "data-objective",
    "move",
  );

  // --- Lesson 1 & 2: march, then fire before the turn closes. ---------------
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("hud-cursor")).toHaveText("4, 4");
  // Commit the march on its own (T138), then fire from the new tile (T139).
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("move");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");

  // Choose the musket from the committed tile, aim it at the picket and
  // confirm the act. The turn is two dispatches: `["move"]`, then `["act"]`.
  await page.getByTestId("action-musket-fire").click();
  await expect(page.getByTestId("hud-phase")).toHaveText("target");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("hud-cursor")).toHaveText("8, 4");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("confirm");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("select");

  // The march and the fire are recorded, and the turn advanced, so the tempo
  // lesson is now active and its acknowledgement is available.
  await expect(page.getByTestId("tutorial-objective-move")).toHaveAttribute(
    "data-complete",
    "true",
  );
  await expect(page.getByTestId("tutorial-objective-act")).toHaveAttribute("data-complete", "true");

  // --- Lesson 3: read the order of battle. ---------------------------------
  await expect(page.getByTestId("tutorial-current-lesson")).toHaveAttribute(
    "data-objective",
    "tempo",
  );
  await expect(page.getByTestId("tutorial-tempo-order").locator("li")).not.toHaveCount(0);
  const tempoAck = page.getByTestId("tutorial-tempo-ack");
  await expect(tempoAck).toBeEnabled();
  await tempoAck.click();
  await expect(page.getByTestId("tutorial-objective-tempo")).toHaveAttribute(
    "data-complete",
    "true",
  );

  // --- Lesson 4: the Articles of War. --------------------------------------
  await expect(page.getByTestId("tutorial-current-lesson")).toHaveAttribute(
    "data-objective",
    "articles",
  );
  await expect(page.getByTestId("tutorial-article-tutorial-no-incendiary")).toHaveAttribute(
    "data-kind",
    "forbid",
  );
  await expect(page.getByTestId("tutorial-article-tutorial-commend-musket-fire")).toHaveAttribute(
    "data-kind",
    "commend",
  );
  await page.getByTestId("tutorial-articles-ack").click();

  // --- Lesson 5: Drill by kit. --------------------------------------------
  await expect(page.getByTestId("tutorial-current-lesson")).toHaveAttribute(
    "data-objective",
    "drill",
  );
  await expect(page.getByTestId("tutorial-drill-summary")).toContainText("Volley Fire");
  await expect(page.getByTestId("tutorial-drill-progress")).toHaveText("0 / 100 Drill");
  await page.getByTestId("tutorial-drill-collect").click();
  await expect(page.getByTestId("tutorial-drill-progress")).toHaveText("40 / 100 Drill");
  await expect(page.getByTestId("tutorial-drill-result")).toContainText("1 ability trained");

  // --- Complete. -----------------------------------------------------------
  await expect(page.getByTestId("tutorial-complete")).toBeVisible();
  for (const objective of ["move", "act", "tempo", "articles", "drill"]) {
    await expect(page.getByTestId(`tutorial-objective-${objective}`)).toHaveAttribute(
      "data-complete",
      "true",
    );
  }

  // Leaving the exercise returns the battlefield to its normal state.
  await page.getByTestId("tutorial-finish").click();
  await expect(page.getByTestId("tutorial-panel")).toHaveCount(0);
});

/**
 * T210 — the first run meets the tutorial on its own action.
 *
 * A fresh campaign has not seen the Drill Square, so the Field's first action
 * offers the exercise over the player's own company; dismissing it marks the save
 * and it never returns.
 */
test("offers the Drill Square on the first campaign action, once", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("campaign-briefing")).toBeVisible();

  // Before any contract the Field has nothing to fight, so no exercise is owed.
  await expect(page.getByTestId("tutorial-panel")).toHaveCount(0);

  // Take the opening posting the briefing offers: the campaign's own board.
  await page.getByTestId("briefing-take-opening").click();

  // The first run is offered **instead of** the company's order card: the drill
  // square is the current task, and T221 stopped the two panels stacking in the
  // same corner with the campaign's card showing through behind the exercise.
  await expect(page.getByTestId("tutorial-panel")).toBeVisible();
  await expect(page.getByTestId("campaign-battle")).toHaveCount(0);
  // A first run leaves the exercise rather than grinding it: the campaign is the
  // point, and the Drill Square stays available from the camp's Scenarios.
  await page.getByTestId("tutorial-close").click({ timeout: 5_000 });
  await expect(page.getByTestId("tutorial-panel")).toHaveCount(0);
  await expect(page.getByTestId("campaign-battle")).toBeVisible();

  // It is remembered on the save: a reload does not offer it again. The autosave
  // write is a promise, so give it a settle before the reload — a fixed short wait
  // raced it under parallel workers.
  await expect(page.getByTestId("tutorial-panel")).toHaveCount(0);
  await page.waitForTimeout(1_200);
  await page.goto("/");
  await expect(page.getByTestId("battle-canvas")).toBeVisible();
  await expect(page.getByTestId("tutorial-panel")).toHaveCount(0);
});
