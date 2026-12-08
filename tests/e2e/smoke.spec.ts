import { expect, test } from "@playwright/test";

import { openSandbox } from "./helpers";

/**
 * Boot smoke: the shipped game is the **campaign**. With no contract taken the
 * Field shows the camp briefing, and the battlefield chrome (Orders Tempo rail,
 * battle log) appears once a board is live.
 */
test("boots into the campaign briefing", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Lines of Glory" })).toBeVisible();
  await expect(page.getByTestId("battle-canvas")).toBeVisible();
  await expect(page.getByTestId("campaign-briefing")).toBeVisible();
  await expect(page.getByTestId("briefing-company")).toHaveText("The Greycoats");

  // T137 — the persistent `aside.hud` column is retired; the briefing stands in
  // for the bottom dock while no action is live.
  await expect(page.locator("aside.hud")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Orders Tempo" })).toHaveCount(0);
});

test("shows the battlefield chrome once a board is live", async ({ page }) => {
  await openSandbox(page);
  await expect(page.getByRole("heading", { name: "Orders Tempo" })).toBeVisible();
  await expect(page.getByTestId("battle-log")).toBeVisible();
});
