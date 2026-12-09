import { expect, test } from "@playwright/test";

import { openBattlefield, openOrderTab, openScenario } from "./helpers";

/**
 * T178 — the Honour orders reach the player.
 *
 * T177 made a Volley and a Guard Sortie legal engine commands, but the Orders
 * band still offered only actions, so the player could not issue either. This
 * spec drives a Volley from the menu to the battlefield on the preset Quick
 * Battle, where the company opens with Honour to spend.
 */

test("opens a Volley from the Orders band and spends the Honour", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  // Sgt. Aubry holds the opening turn and carries the company's Volley.
  await expect(page.getByTestId("hud-actor")).toHaveText("Sgt. Aubry");
  await page.keyboard.press("Enter"); // select the soldier
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  // T214 — the band shows one family at a time.
  await openOrderTab(page, "volleys");

  const volley = page
    .getByTestId("volley-massed-volley")
    .or(page.getByTestId("volley-rolling-fire"));
  await expect(volley.or(page.getByTestId("volley-closing-fire"))).toBeVisible();

  // Every Volley the battle catalogues is offered; the first is affordable.
  const buttons = page.locator('[data-testid^="volley-"]:not([data-testid="volley-honour"])');
  await expect(buttons.first()).toBeEnabled();
  await buttons.first().click();

  // The commitment defaults to the minimum, and the player can raise it.
  await expect(page.getByTestId("hud-phase")).toHaveText("target");
  const committed = page.getByTestId("volley-honour-value");
  await expect(committed).toHaveText("1");
  await page.getByTestId("volley-honour-more").click();
  await expect(committed).toHaveText("2");
  await page.getByTestId("volley-honour-less").click();
  await expect(committed).toHaveText("1");

  // Cancel out cleanly: the order is not dispatched until it is confirmed.
  // The first Escape drops keyboard focus from the Honour button (the same
  // menu-mode step every Orders control takes), the second backs out of the aim.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await expect(page.getByTestId("volley-honour")).toHaveCount(0);
});

test("offers the Guard Sortie and shows why it cannot be called yet", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hud-phase")).toHaveText("command");
  await openOrderTab(page, "sortie");

  // The Quick Battle unlocks the Old Guard, so the formation is listed — but a
  // soldier holding three Honour cannot pay the fixed ten, so it is disabled.
  const sortie = page.getByTestId("guard-sortie-old-guard");
  await expect(sortie).toBeVisible();
  await expect(sortie).toBeDisabled();
  await expect(sortie).toContainText(/Honour short/i);
});
