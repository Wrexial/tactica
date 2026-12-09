import { expect, test } from "@playwright/test";

import { openBattlefield, openOrderTab, openScenario } from "./helpers";

/**
 * T214 — the Orders band leaves the field visible.
 *
 * Playtesting feedback: the Orders menu was "very intrusive". It had grown to
 * five stacked families plus the tempo rail, and could cover the lower half of
 * the screen. It now shows one family at a time behind a compact strip.
 */

test("the band shows one family at a time and stays short", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("action-menu")).toBeVisible();

  const band = page.getByTestId("action-menu");

  // The strip offers the families this battle has — Quick Battle brings Volleys,
  // General Orders, cards and a formation — and exactly one is showing.
  await expect(page.getByTestId("order-tabs")).toBeVisible();
  expect(await page.locator('[role="tab"][aria-selected="true"]').count()).toBe(1);

  // One row of order buttons, not five sections: the action list is the only
  // family rendered.
  await expect(
    page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])').first(),
  ).toBeVisible();
  await expect(page.locator('[data-testid^="volley-"]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="order-card-"]')).toHaveCount(0);

  // And the whole band is a small slice of a 800px-tall viewport, not half of it.
  const box = await band.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeLessThan(280);
});

test("switching families swaps the row instead of stacking it", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("action-menu")).toBeVisible();

  await openOrderTab(page, "volleys");
  await expect(page.locator('[data-testid^="volley-"]').first()).toBeVisible();
  await expect(
    page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])'),
  ).toHaveCount(0);

  await openOrderTab(page, "cards");
  await expect(page.locator('[data-testid^="order-card-"]').first()).toBeVisible();
  await expect(page.locator('[data-testid^="volley-"]')).toHaveCount(0);

  // End Turn is always there, whichever family is showing.
  await expect(page.getByTestId("end-turn")).toBeVisible();
});

test("only lists the families the soldier actually has", async ({ page }) => {
  // The sandbox Field's soldiers carry no Volley, no privilege and no card, so
  // those tabs never appear — the strip grows with the war, not with the code.
  await openBattlefield(page);
  await openScenario(page, "sandbox");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("action-menu")).toBeVisible();

  await expect(
    page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])').first(),
  ).toBeVisible();
  await expect(page.getByTestId("order-tab-volleys")).toHaveCount(0);
  await expect(page.getByTestId("order-tab-cards")).toHaveCount(0);
});
