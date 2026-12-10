import { expect, test } from "@playwright/test";

import { openBattlefield, openCamp, openScenario } from "./helpers";

/**
 * T193/T194 — one game, one front door.
 *
 * The build used to open on a sandbox demo with ten top-level tabs, most of them
 * camp screens the camp suite already routed to. The game is the **campaign**
 * now: the Field shows the company's standing until a contract is taken, and the
 * camp is one place reached from one tab.
 */

test("opens on the campaign, not a sandbox", async ({ page }) => {
  await openBattlefield(page);

  // No live action ⇒ the briefing, and no commandable board behind it.
  await expect(page.getByTestId("campaign-briefing")).toBeVisible();
  await expect(page.getByTestId("briefing-company")).toHaveText("The Greycoats");
  await expect(page.getByTestId("briefing-standing")).toContainText("Day 12");
  await expect(page.getByTestId("briefing-standing")).toContainText("900 Crowns");
  await expect(page.getByTestId("briefing-posting")).toContainText("Articles of War");
  await expect(page.getByTestId("action-menu")).toHaveCount(0);
  await expect(page.getByTestId("end-turn")).toHaveCount(0);

  // The briefing's one next step opens the Mess.
  await page.getByTestId("briefing-to-mess").click();
  await expect(page.getByTestId("mess-screen")).toBeVisible();
});

test("navigates four places, not ten", async ({ page }) => {
  await openBattlefield(page);

  const nav = page.getByRole("navigation", { name: "Screens" });
  await expect(nav.getByRole("button")).toHaveCount(4);
  for (const id of ["nav-battle", "nav-menu", "nav-guide", "nav-settings"]) {
    await expect(nav.getByTestId(id)).toBeVisible();
  }
  // The camp screens are inside the camp, not in the game's navigation.
  for (const gone of [
    "nav-quick-battle",
    "nav-posts",
    "nav-mess",
    "nav-map",
    "nav-depot",
    "nav-saves",
    "nav-lobby",
    "nav-tutorial",
  ]) {
    await expect(page.getByTestId(gone)).toHaveCount(0);
  }
});

test("reaches every camp screen from the camp", async ({ page }) => {
  await openBattlefield(page);
  await openCamp(page, "main");

  for (const [id, testId] of [
    ["company", "company-screen"],
    ["post", "post-screen"],
    ["equipment", "equipment-screen"],
    ["abilities", "abilities-screen"],
    ["depot", "depot-screen"],
    ["mess", "mess-screen"],
    ["campaign-map", "campaign-map-screen"],
    ["saves", "saves-screen"],
    ["scenarios", "scenarios-screen"],
  ] as const) {
    await openCamp(page, id);
    await expect(page.getByTestId(testId)).toBeVisible();
  }
});

test("keeps the sandbox scenes behind the camp", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");

  // The Quick Battle is a development scene, and it says so.
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();
  await page.getByTestId("nav-menu").click();
  await expect(page.getByTestId("menus")).toBeVisible();
});

/**
 * T212 — starting a new campaign is reachable from the home screen.
 *
 * The only route used to be the camp's Saves list, which a player has no reason
 * to visit when what they want is a fresh war. The briefing offers it, armed
 * behind a confirmation because it replaces the working company and its autosave.
 */
test("begins a new campaign from the briefing, behind a confirmation", async ({ page }) => {
  await openBattlefield(page);
  await expect(page.getByTestId("campaign-briefing")).toBeVisible();

  // Advance the clock, so a fresh campaign is visibly different from this one.
  await openCamp(page, "saves");
  await page.getByTestId("saves-advance-day").click();
  await expect(page.getByTestId("saves-current-day")).toHaveText("13");
  await page.getByTestId("nav-battle").click();

  // Armed, not fired: the briefing explains what it replaces and offers a way out.
  await page.getByTestId("briefing-new-campaign").click();
  await expect(page.getByTestId("briefing-new-campaign-hint")).toContainText(
    "replaces this company",
  );
  await page.getByTestId("briefing-new-campaign-no").click();
  await expect(page.getByTestId("briefing-new-campaign-hint")).toHaveCount(0);
  await expect(page.getByTestId("briefing-standing")).toContainText("Day 13");

  // Now go through with it.
  await page.getByTestId("briefing-new-campaign").click();
  await page.getByTestId("briefing-new-campaign-yes").click();
  await expect(page.getByTestId("campaign-briefing")).toBeVisible();
  await expect(page.getByTestId("briefing-company")).toHaveText("The Greycoats");
  await expect(page.getByTestId("briefing-standing")).toContainText("Day 12");
  await expect(page.getByTestId("briefing-standing")).toContainText("900 Crowns");
});

test("the campaign briefing is on screen, not clipped below the canvas (T221)", async ({
  page,
}) => {
  // The briefing is the game's home screen: the company, the day's standing
  // orders and the one next step. It had no CSS of its own, so it rendered in
  // normal flow *below* a canvas that fills the stage and was clipped away — and
  // `toBeVisible()` passed, because Playwright does not require an element to be
  // inside the viewport. Its box must now sit inside the stage.
  await openBattlefield(page);
  const briefing = page.getByTestId("campaign-briefing");
  await expect(briefing).toBeVisible();

  const box = await briefing.boundingBox();
  const stage = await page.locator(".stage").boundingBox();
  expect(box).not.toBeNull();
  expect(stage).not.toBeNull();
  if (box === null || stage === null) return;

  expect(box.y).toBeGreaterThanOrEqual(stage.y);
  expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height);
  expect(box.x).toBeGreaterThanOrEqual(stage.x);

  // And it really is the home screen: the company and its next step are readable.
  await expect(page.getByTestId("briefing-company")).toHaveText("The Greycoats");
  await expect(page.getByTestId("briefing-take-opening")).toBeVisible();
});
