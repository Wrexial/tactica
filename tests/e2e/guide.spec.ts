import { expect, test } from "@playwright/test";

import { openBattlefield } from "./helpers";

/**
 * T171 — the in-game Field Manual.
 *
 * The player guide exists as `docs/HOW_TO_PLAY.md`, but the build needs a
 * version that is one tap away while playing. This spec proves the manual is
 * reachable from the navigation bar, renders every section (field, controls,
 * turn, fighting, company, campaign, Honour, the Articles), and returns to the
 * battlefield from its close button. T226 also pins the camp layout and the
 * recruiting office the manual describes, so the copy cannot drift from the
 * shipped screens again without a failure.
 */
test("opens the Field Manual, shows every section and returns to the field", async ({ page }) => {
  await openBattlefield(page);

  await page.getByTestId("nav-guide").click();
  await expect(page.getByTestId("guide-screen")).toBeVisible();

  for (const id of [
    "shape",
    "field",
    "camp",
    "controls",
    "turn",
    "fighting",
    "company",
    "campaign",
    "curve",
    "theatre",
    "saves",
    "honour",
    "commission",
    "law",
    "generalOrders",
  ]) {
    await expect(page.getByTestId(`guide-section-${id}`)).toBeVisible();
  }

  // The manual names the controls and the turn loop in player language.
  await expect(page.getByTestId("guide-section-controls")).toContainText("T / gamepad Y");
  await expect(page.getByTestId("guide-section-turn")).toContainText("End Turn");
  // T192 — the manual now explains every system; there is no "not yet" note
  // left, because every designed system has a live path.
  await expect(page.getByTestId("guide-section-honour")).toContainText("Honour");
  await expect(page.getByTestId("guide-section-commission")).toContainText("commissioned");
  await expect(page.getByTestId("guide-section-law")).toContainText("Court-Martial");
  await expect(page.getByTestId("guide-section-curve")).toContainText("starts small");
  await expect(page.getByTestId("guide-section-theatre")).toContainText(
    "fought where it is posted",
  );
  await expect(page.getByTestId("guide-section-saves")).toContainText(
    "resumes the war you were fighting",
  );
  await expect(page.getByTestId("guide-section-camp")).toContainText(
    "Nothing in the camp is a preview",
  );
  // T226 — the manual names the grouped camp, the soldier sheet and the
  // recruiting office (T224/T225) rather than the old flat sidebar.
  await expect(page.getByTestId("guide-section-camp")).toContainText("Company screen");
  await expect(page.getByTestId("guide-section-camp")).toContainText("recruiting office");
  await expect(page.getByTestId("guide-section-shape")).toContainText("soldier's sheet");
  await expect(page.getByTestId("guide-section-shape")).toContainText("recruiting office");
  await expect(page.getByTestId("guide-section-company")).toContainText("recruiting office");
  await expect(page.getByTestId("guide-section-curve")).toContainText("recruiting office");
  await expect(page.getByTestId("guide-section-generalOrders")).toContainText(
    "General Order is the company",
  );

  await page.getByTestId("guide-close").click();
  await expect(page.getByTestId("battle-canvas")).toBeVisible();
});

test("backs out of the Field Manual with Escape", async ({ page }) => {
  await openBattlefield(page);
  await page.getByTestId("nav-guide").click();
  await expect(page.getByTestId("guide-screen")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("battle-canvas")).toBeVisible();
});
