import { openCamp } from "./helpers";
import { expect, test } from "@playwright/test";

/**
 * T052 — post-change screen.
 *
 * The screen is presentation over the pure progression helpers (T051): it must
 * **gate post changes by unlock requirements** and **show Drill progress**. The
 * barracks is reached from the app shell's "Barracks" tab (`nav-posts`); the
 * screen is seeded with a deterministic demo soldier (Sgt. Aubry, France
 * fusilier) so these assertions are stable across reloads.
 */

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openCamp(page, "post");
  await expect(page.getByTestId("post-screen")).toBeVisible();
});

test("opens on the soldier's current primary and attached posts", async ({ page }) => {
  // T208 — a newly raised sergeant: a fusilier with no attached command yet.
  await expect(page.getByTestId("post-current-primary")).toHaveText("Fusilier");
  await expect(page.getByTestId("post-current-attached")).toHaveText("—");
});

test("locks the branch posts until kit is mastered", async ({ page }) => {
  // T208 — nothing is mastered yet, so Grenadier (needs 2) stays shut…
  await expect(page.getByTestId("post-grenadier-status")).toHaveText("Locked");
  await expect(page.getByTestId("post-grenadier-set-primary")).toBeDisabled();

  // …while Fusilier is the current primary, so its own control is a no-op.
  await expect(page.getByTestId("post-fusilier-status")).toHaveText("Current");
  await expect(page.getByTestId("post-fusilier-set-primary")).toBeDisabled();
});

test("locks posts whose mastery requirement is unmet and shows progress", async ({ page }) => {
  // Colour Guard needs three fusilier abilities; none are mastered yet.
  await expect(page.getByTestId("post-colour-guard-status")).toHaveText("Locked");
  await expect(page.getByTestId("post-colour-guard-requirement")).toHaveText(
    "Requires 3 from Fusilier (0/3)",
  );
  await expect(page.getByTestId("post-colour-guard-set-primary")).toBeDisabled();
});

test("shows Drill progress toward ability mastery", async ({ page }) => {
  // T208 — the sergeant's musket has taught 40 of the 100 Drill Volley Fire needs.
  await expect(page.getByTestId("drill-volley-fire-progress")).toHaveText("40 / 100");
  await expect(page.getByTestId("drill-volley-fire-status")).toHaveText("In training");
});

test("refuses a post change the mastery gate has not opened", async ({ page }) => {
  // T208 — a branch post is locked until its parent's kit is mastered, so the
  // control is disabled and the primary post cannot move yet.
  await expect(page.getByTestId("post-grenadier-set-primary")).toBeDisabled();
  await expect(page.getByTestId("post-current-primary")).toHaveText("Fusilier");

  // The locked post stays locked — drill, not the primary choice, is the gate.
  await expect(page.getByTestId("post-colour-guard-set-primary")).toBeDisabled();
});
