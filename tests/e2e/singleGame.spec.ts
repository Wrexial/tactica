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
