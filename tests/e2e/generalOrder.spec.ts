import { expect, test } from "@playwright/test";

import { openBattlefield, openOrderTab, openScenario } from "./helpers";

/**
 * T191 — the company's privilege reaches the player.
 *
 * T190 made a General Order a legal command and the cheapest order in the game
 * (it costs no turn), but the Field offered none. This spec invokes one on the
 * Quick Battle and pins the two things that make it special: the Article leaves
 * the posting, and the soldier can still act afterwards.
 */

test("invokes a General Order and keeps the soldier's turn", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter"); // select the acting soldier
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "orders");
  await expect(page.getByTestId("hud-actor")).toHaveText("Sgt. Aubry");

  const warrant = page.getByTestId("general-order-royal-warrant");
  await expect(warrant).toBeVisible();
  await expect(warrant).toContainText("1 of 1");
  await expect(warrant).toBeEnabled();

  // Invoking it amends the posting without closing the turn: the same soldier
  // still owns it, and the privilege now has no waivers left.
  await warrant.click();
  await expect(page.getByTestId("hud-actor")).toHaveText("Sgt. Aubry");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "orders");
  await expect(page.getByTestId("end-turn")).toBeVisible();
  await expect(page.getByTestId("general-order-royal-warrant")).toBeDisabled();
  await expect(page.getByTestId("general-order-royal-warrant")).toContainText("Cannot be invoked");
  await expect(page.getByTestId("animation-log")).toContainText(/General Order|Counter-Order/i);
});

test("greys the privilege out once its one waiver is spent", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "orders");
  await page.getByTestId("general-order-royal-warrant").click();

  // Both authored privileges are one-use, so the band shows the spent one
  // disabled rather than hiding it: the player can see what they have used.
  await expect(page.getByTestId("general-order-royal-warrant")).toBeDisabled();
});
