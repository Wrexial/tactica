import { expect, test } from "@playwright/test";

import { openCamp } from "./helpers";

/**
 * T084 — camp menu suite.
 *
 * The suite is a presentation router over the authored data and the pure
 * engine helpers: a main hub plus the company roll, the post, equipment and
 * ability screens, and the pre-existing depot, mess and campaign-map screens.
 * It is reached from the app shell's "Camp Orders" tab (`nav-menu`) and seeded
 * with a deterministic demo company (The Greycoats) and five soldiers, so these
 * assertions are stable across reloads.
 */

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("nav-menu").click();
  await expect(page.getByTestId("menus")).toBeVisible();
});

test("opens on the main hub with the company's war chest", async ({ page }) => {
  await expect(page.getByTestId("menu-main")).toBeVisible();
  // T187 — the camp now reads the **campaign** company, so the treasury here is
  // the one the Mess spends (the demo campaign opens on 900 Crowns).
  await expect(page.getByTestId("menu-summary-crowns")).toHaveText("900 Crowns");
  await expect(page.getByTestId("menu-summary-honours")).toHaveText("3");
  await expect(page.getByTestId("menu-summary-roster")).toHaveText("5 soldiers");
  await expect(page.getByTestId("menu-summary-day")).toHaveText("12");
});

test("the company roll lists every soldier and opens a service record", async ({ page }) => {
  await page.getByTestId("menu-nav-company").click();
  await expect(page.getByTestId("company-screen")).toBeVisible();

  await expect(page.getByTestId("company-roster").locator("li")).toHaveCount(5);
  await expect(page.getByTestId("company-selected-name")).toHaveText("Sgt. Aubry");
  await expect(page.getByTestId("company-kit-weapon")).toContainText("Baker Rifle");

  await page.getByTestId("company-soldier-unit-voss").click();
  await expect(page.getByTestId("company-selected-name")).toHaveText("Lt. Voss");
  await expect(page.getByTestId("company-kit-weapon")).toContainText("Light Carbine");
});

test("the barracks screen gates posts by mastery and shows Drill", async ({ page }) => {
  await page.getByTestId("menu-nav-post").click();
  await expect(page.getByTestId("post-screen")).toBeVisible();

  // T187/T194 — the roll is the campaign company, and its sergeant is a veteran:
  // two fusilier abilities are mastered (Grenadier unlocked) and a third is in
  // training, while the deeper posts stay shut.
  await expect(page.getByTestId("post-grenadier-status")).toHaveText("Unlocked");
  await expect(page.getByTestId("post-colour-guard-status")).toHaveText("Locked");
  await expect(page.getByTestId("drill-aim-vitals-progress")).toHaveText("40 / 150");
  await expect(page.getByTestId("drill-aim-vitals-status")).toHaveText("In training");
});

test("the equipment screen swaps kit and changes the fielded stats", async ({ page }) => {
  await page.getByTestId("menu-nav-equipment").click();
  await expect(page.getByTestId("equipment-screen")).toBeVisible();

  await expect(page.getByTestId("equipment-item-weapon")).toHaveText("Baker Rifle");
  const steel = page.getByTestId("equipment-stat-atk");
  const before = await steel.textContent();

  // Swap to any other weapon the soldier may carry: the list is authored per
  // post, so this clicks the first option that is not the one already in hand.
  const options = page.locator('[data-testid^="equipment-equip-weapon-"]');
  const count = await options.count();
  expect(count).toBeGreaterThan(1);
  for (let index = 0; index < count; index++) {
    const option = options.nth(index);
    const label = (await option.textContent()) ?? "";
    if (label.includes("Baker Rifle")) continue;
    await option.click();
    break;
  }

  await expect(page.getByTestId("equipment-item-weapon")).not.toHaveText("Baker Rifle");
  await expect(steel).not.toHaveText(before ?? "");
});

test("the ability ledger shows Drill progress and kit instruction", async ({ page }) => {
  await page.getByTestId("menu-nav-abilities").click();
  await expect(page.getByTestId("abilities-screen")).toBeVisible();

  await expect(page.getByTestId("ability-aim-vitals-progress")).toHaveText("40 / 150 Drill");
  await expect(page.getByTestId("ability-aim-vitals-status")).toHaveText("In training");

  // The Baker Rifle teaches Aim Vitals; the ledger names the source kit.
  await expect(page.getByTestId("ability-kit-baker-rifle")).toContainText("Baker Rifle");
  await expect(page.getByTestId("ability-kit-baker-rifle")).toContainText("Aim Vitals");
});

test("reaches the depot, mess and campaign map from the sidebar", async ({ page }) => {
  await page.getByTestId("menu-nav-depot").click();
  await expect(page.getByTestId("depot-screen")).toBeVisible();

  await page.getByTestId("menu-nav-mess").click();
  await expect(page.getByTestId("mess-screen")).toBeVisible();

  await page.getByTestId("menu-nav-campaign-map").click();
  await expect(page.getByTestId("campaign-map-screen")).toBeVisible();
});

test("returns to the battlefield from the suite", async ({ page }) => {
  await page.getByTestId("menu-nav-field").click();
  await expect(page.getByTestId("menus")).toHaveCount(0);
  await expect(page.getByTestId("battle-canvas")).toBeVisible();
});

/**
 * T187 — the camp roll is the campaign company, so its Commission award spends
 * a real Regimental Honour. The demo campaign opens holding three.
 */
test("awards a Commission in camp and spends a Regimental Honour", async ({ page }) => {
  await page.getByTestId("menu-nav-company").click();
  await expect(page.getByTestId("company-screen")).toBeVisible();

  await expect(page.getByTestId("menu-summary-honours")).toHaveCount(0); // the hub, not the roll
  const award = page.getByTestId("company-commission-award");
  await expect(award).toBeVisible();
  await expect(page.getByTestId("company-commission")).toContainText("Regimental Honour");

  await award.click();

  // The medal is pinned to that soldier and the button is replaced by the record.
  await expect(page.getByTestId("company-commission")).toContainText("Holds a Commission");
  await expect(page.getByTestId("company-commission-award")).toHaveCount(0);
  await expect(page.getByTestId("company-commissioned").first()).toBeVisible();
});

/**
 * T196 — the camp edits the company, and the edit survives.
 *
 * The suite used to hold its own roster, so a post change "worked" for one
 * render. Now a change in the barracks writes through to the campaign save, so
 * leaving the camp and coming back shows the same soldier.
 */
test("a post change in the camp survives leaving and re-entering", async ({ page }) => {
  await openCamp(page, "post");
  await expect(page.getByTestId("post-current-primary")).toHaveText("Fusilier");

  await page.getByTestId("post-grenadier-set-primary").click();
  await expect(page.getByTestId("post-current-primary")).toHaveText("Grenadier");

  // Leave the camp for the Field and come back: the roster is the save, so the
  // change is still there.
  await page.getByTestId("nav-battle").click();
  await openCamp(page, "post");
  await expect(page.getByTestId("post-current-primary")).toHaveText("Grenadier");
});

/**
 * T197 — the Quartermaster trades the campaign's war chest.
 *
 * The camp's depot used to keep its own company, so a purchase never reached the
 * Mess. Buying now spends the save's Crowns, which the Mess shows on the same
 * screen.
 */
test("a purchase in the Quartermaster spends the campaign's Crowns", async ({ page }) => {
  await openCamp(page, "mess");
  const messBefore = await page.getByTestId("mess-company-crowns").textContent();

  await openCamp(page, "depot");
  await expect(page.getByTestId("depot-screen")).toBeVisible();
  const goldBefore = await page.getByTestId("depot-company-crowns").textContent();

  // Buy the first affordable line in the depot that is open in the company's
  // region; the screen greys out anything the war chest cannot pay for.
  const buys = page.locator('[data-testid^="depot-buy-"]:not([disabled])');
  expect(await buys.count()).toBeGreaterThan(0);
  await buys.first().click();
  await expect(page.getByTestId("depot-company-crowns")).not.toHaveText(goldBefore ?? "");
  const goldAfter = await page.getByTestId("depot-company-crowns").textContent();

  // The Mess reads the same ledger.
  await openCamp(page, "mess");
  const messAfter = await page.getByTestId("mess-company-crowns").textContent();
  expect(messBefore).not.toBe(messAfter);
  expect(messAfter).toBe(goldAfter);
});
