import { expect, test } from "@playwright/test";

import { openBattlefield, openCamp, openSandbox, openScenario } from "./helpers";

/**
 * Tooltips & info (UX).
 *
 * The Field is dense with terms and numbers a new player cannot read. These
 * specs prove the three surfaces explain themselves on hover **and** on
 * keyboard focus: the HUD term markers, the Orders menu's ability descriptions,
 * and the Orders Tempo tray's soldier stat lines.
 */
test("explains the HUD terms on hover and on focus", async ({ page }) => {
  // T193/T194 — the game opens on the campaign Field, so a spec that wants a
  // commandable board opens a sandbox scene through the camp first.
  await openBattlefield(page);
  await openScenario(page, "sandbox");

  await page.getByTestId("hud-help-move-range").hover();
  await expect(page.getByTestId("hud-help-move-range-bubble")).toBeVisible();
  await expect(page.getByTestId("hud-help-move-range-bubble")).toContainText(/reach this turn/i);

  // Keyboard focus reveals the bubble too, and the trigger points at it.
  await page.getByTestId("hud-help-danger-zone").focus();
  await expect(page.getByTestId("hud-help-danger-zone-bubble")).toBeVisible();
  await expect(page.getByTestId("hud-help-danger-zone")).toHaveAttribute("aria-describedby", /.+/);
});

test("explains an Orders action with its rules text and numbers", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "sandbox");

  await page.keyboard.press("Enter"); // select the acting soldier
  await expect(page.getByTestId("action-menu")).toBeVisible();

  const bubble = page.getByTestId("order-info-musket-fire");
  await page.getByTestId("action-musket-fire").hover();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("Range");
  await expect(bubble).toContainText("Target");
  await expect(bubble).toContainText("Cost");
});

test("shows an authored ability's description in Quick Battle", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "quick-battle");
  await expect(page.getByTestId("skirmish-battle")).toBeVisible();

  await page.keyboard.press("Enter"); // select Pte. Okafor
  await expect(page.getByTestId("action-menu")).toBeVisible();

  const bubble = page.getByTestId("order-info-aimed-shot");
  await page.getByTestId("action-aimed-shot").hover();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText(/place a single ball precisely/i);
});

test("shows a soldier's stat line from the Orders Tempo tray", async ({ page }) => {
  await openBattlefield(page);
  await openScenario(page, "sandbox");

  const bubble = page.getByTestId("tempo-info-0");
  await page.getByTestId("tempo-entry-0").hover();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("HP");
  await expect(bubble).toContainText("Élan");
});

test("explains a depot item's stats before you buy it", async ({ page }) => {
  await page.goto("/");
  await openCamp(page, "depot");
  await expect(page.getByTestId("depot-screen")).toBeVisible();

  await page.locator(".depot-item-name").first().hover();
  const bubble = page.locator('[data-testid^="depot-info-"]').first();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("Slot");
  await expect(bubble).toContainText(/Weapon|Off-hand|Uniform|Head|Accessory/);
});

/**
 * T213 — hints wait for the player, rather than answering a passing pointer.
 *
 * The Orders band holds a dozen triggers, so an instant `pointerenter` bubble per
 * button meant sweeping across it to reach End Turn sprayed bubbles over the
 * battlefield. A resting pointer is a question; a passing one is not.
 */
test("a pointer swept across the Orders band opens no bubbles", async ({ page }) => {
  await openSandbox(page);
  await page.keyboard.press("Enter"); // select the acting soldier
  await expect(page.getByTestId("action-menu")).toBeVisible();

  // `action-menu` is the band itself, so keep it out of the trigger list.
  const buttons = page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(2);

  // Sweep across the row the way a player reaching for End Turn would: no rest.
  for (let index = 0; index < count; index++) {
    await buttons.nth(index).hover({ force: true });
  }
  await expect(page.locator('[data-testid$="-info-"][role="tooltip"]')).toHaveCount(0);
  await expect(page.locator(".tip__bubble")).toHaveCount(0);
});

test("resting on a trigger still opens its hint", async ({ page }) => {
  await openSandbox(page);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("action-menu")).toBeVisible();

  // `hover` holds the pointer, so the intent delay elapses and the bubble opens.
  const first = page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])').first();
  await first.hover();
  await expect(page.locator(".tip__bubble").first()).toBeVisible();
});

test("keyboard focus opens a hint at once, without waiting", async ({ page }) => {
  await openSandbox(page);

  // Focus is deliberate, so the intent delay does not apply to it.
  await page.getByTestId("hud-help-move-range").focus();
  await expect(page.getByTestId("hud-help-move-range-bubble")).toBeVisible({ timeout: 300 });
});
