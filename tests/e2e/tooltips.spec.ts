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
test("explains the HUD terms from one deliberate trigger", async ({ page }) => {
  // T193/T194 — the game opens on the campaign Field, so a spec that wants a
  // commandable board opens a sandbox scene through the camp first.
  await openBattlefield(page);
  await openScenario(page, "sandbox");

  // T220 — the strip carries **one** `?`, not one per term, and it explains the
  // line itself. The rest of the numbers live in the "Field state" disclosure,
  // where each one carries its own explanation beside it.
  const help = page.getByTestId("hud-help");
  const bubble = page.getByTestId("hud-help-bubble");
  await help.hover();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText(/who holds the turn/i);

  // The secondary numbers explain themselves where they are read.
  await page.getByTestId("hud-more").click();
  await expect(page.getByTestId("hud-help-move-range")).toContainText(/reach this turn/i);
  await expect(page.getByTestId("hud-help-danger-zone")).toContainText(/strike next turn/i);

  // Focus reveals the bubble too, and the trigger points at it for assistive
  // tech. The press on the field dismisses it first; a **keyboard** player then
  // reaches the `?` by key, which is what makes focus deliberate (T218).
  await page.locator(".stage").click({ position: { x: 12, y: 12 } });
  await expect(bubble).toHaveCount(0);
  await page.keyboard.press("Tab");
  await help.focus();
  await expect(bubble).toBeVisible();
  await expect(help).toHaveAttribute("aria-describedby", /.+/);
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

  await page.keyboard.press("Enter"); // select the acting soldier, Sgt. Aubry
  await expect(page.getByTestId("action-menu")).toBeVisible();

  // T229 — the Orders band offers only the acting soldier's own orders: Aubry
  // (fusilier) has Volley Fire, not the marksman's Aimed Shot.
  await expect(page.getByTestId("action-aimed-shot")).toHaveCount(0);

  const bubble = page.getByTestId("order-info-volley-fire");
  await page.getByTestId("action-volley-fire").hover();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText(/three ranks fire by word of command/i);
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
  await page.getByTestId("hud-help").focus();
  await expect(page.getByTestId("hud-help-bubble")).toBeVisible({ timeout: 300 });
});

test("a press pins the hint open and lets go of it again (T218)", async ({ page }) => {
  await openSandbox(page);

  const trigger = page.getByTestId("hud-help");
  const bubble = page.getByTestId("hud-help-bubble");
  await expect(bubble).toHaveCount(0);

  // One press pins the bubble: the pointer does not have to stay on the trigger
  // to read it, which is the point of a press.
  await trigger.click();
  await expect(bubble).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  // Move the pointer away: a pinned bubble stays.
  await page.mouse.move(4, 4);
  await expect(bubble).toBeVisible();

  // A second press closes it.
  await trigger.click();
  await expect(bubble).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("a press elsewhere or Escape dismisses a pinned hint (T218)", async ({ page }) => {
  await openSandbox(page);

  const trigger = page.getByTestId("hud-help");
  const bubble = page.getByTestId("hud-help-bubble");

  // Pressing the field dismisses it — that press also reaches the battlefield,
  // which is why the bubble must never sit over the tiles the player is using.
  await trigger.click();
  await expect(bubble).toBeVisible();
  await page.locator(".stage").click({ position: { x: 10, y: 10 } });
  await expect(bubble).toHaveCount(0);

  // Escape does the same for a keyboard player.
  await trigger.click();
  await expect(bubble).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
});

test("a pressed trigger does not leave a hint behind when the field moves on (T218)", async ({
  page,
}) => {
  await openSandbox(page);
  await page.keyboard.press("Enter"); // select the acting soldier
  await expect(page.getByTestId("action-menu")).toBeVisible();

  // Press an Orders action (the tooltip trigger is the button). The press fires
  // the order *and* pins nothing: a player clicking orders must not accumulate
  // bubbles over the field.
  const action = page.locator('[data-testid^="action-"]:not([data-testid="action-menu"])').first();
  await action.click();
  await expect(page.locator(".tip__bubble")).toHaveCount(0);
});
