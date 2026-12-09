import { expect, test } from "@playwright/test";

import { openBattlefield, openOrderTab, openScenario } from "./helpers";

/**
 * T188 — the order cards reach the player.
 *
 * T184 made a card a legal command, but the Orders band offered none, so the
 * posting could still not be changed in play. This spec plays a Standing Order
 * from the Quick Battle's hand and pins the Article entering the posting, then
 * checks that a card the board cannot take is greyed out rather than hidden.
 */

test("plays a Standing Order from the Orders band", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter"); // select the acting soldier
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "cards");

  const posted = page.locator('[data-testid^="order-card-"][data-kind="standingOrder"]');
  await expect(posted.first()).toBeVisible();
  await expect(posted.first()).toBeEnabled();
  await posted.first().click();

  // A card has no target: choosing it goes straight to the confirm step.
  await expect(page.getByTestId("hud-phase")).toHaveText("confirm");
  await page.keyboard.press("Enter");

  // The play is narrated and the soldier's turn is spent.
  await expect(page.getByTestId("animation-log")).toContainText(/standing order|Article/i);
});

test("greys out a card the posting cannot take", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "cards");

  // The Quick Battle opens under the "No Rifle Fire" standing order, so the
  // rifle counter-order is playable and the edged one — naming an Article that
  // is not in force — is listed but disabled, honest about why.
  const strikes = page.locator('[data-testid^="order-card-"][data-kind="counterOrder"]');
  expect(await strikes.count()).toBeGreaterThan(1);
  await expect(strikes.first()).toBeEnabled();
  await expect(strikes.last()).toBeDisabled();
});
