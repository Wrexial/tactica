import { expect, type Page } from "@playwright/test";

/**
 * Navigate to the app and wait until the battlefield input controller is bound.
 *
 * The key/pointer listeners are attached only after Pixi's async `app.init()`
 * resolves (`src/ui/App.tsx`), but the DOM HUD renders before then. A test that
 * dispatches input straight after `page.goto("/")` can therefore race the init
 * and have its first keypresses dropped. Always await this before driving the
 * battlefield; the canvas carries `data-input-ready` once listeners are live.
 */
export async function openBattlefield(page: Page): Promise<void> {
  await page.goto("/");
  // The WebGL init can take longer than the default 5s when several workers
  // cold-start at once (and on CI); the ready flag is what matters, not the
  // clock, so give it a generous window instead of flaking the whole spec.
  await expect(page.getByTestId("battle-canvas")).toHaveAttribute("data-input-ready", "true", {
    timeout: 20_000,
  });
}

/**
 * T194 — open the camp on a named screen.
 *
 * The game has four places now (Field, Camp, Field Manual, Settings) and every
 * camp screen lives in the suite, so a spec reaches the Mess, the barracks, the
 * depot, the map, saves or the sandbox scenarios the way a player does.
 */
export async function openCamp(
  page: Page,
  screen:
    | "main"
    | "company"
    | "post"
    | "equipment"
    | "abilities"
    | "depot"
    | "mess"
    | "campaign-map"
    | "saves"
    | "scenarios" = "company",
): Promise<void> {
  await page.getByTestId("nav-menu").click();
  await expect(page.getByTestId("menus")).toBeVisible();

  // T224 — the camp opens on the company roll. Post, kit and drill are **tabs of
  // one soldier's sheet**, so a spec that wants one of them selects the soldier
  // and then the tab, exactly as a player does.
  if (screen === "post" || screen === "equipment" || screen === "abilities") {
    await page.getByTestId(`soldier-tab-${screen}`).click();
    await expect(page.getByTestId("company-screen")).toBeVisible();
    return;
  }

  // "main" is the pre-T224 hub; the roll is the camp's home now.
  if (screen === "main" || screen === "company") return;

  await page.getByTestId(`menu-nav-${screen}`).click();
  await expect(page.getByTestId("menus")).toBeVisible();
}

/** T194 — open a sandbox scenario (the development scenes) from the camp. */
export async function openScenario(
  page: Page,
  id: "quick-battle" | "sandbox" | "tutorial" | "lobby",
): Promise<void> {
  await openCamp(page, "scenarios");
  await page.getByTestId(`scenario-${id}`).click();
}

/**
 * T193 — open the **sandbox Field**: the authored demonstration action, reached
 * through the camp's Scenarios screen.
 *
 * The shipped game boots into the campaign, where the Field shows a briefing
 * until a contract is taken. Specs that exercise the battlefield itself (HUD,
 * turn loop, input, animations, forecasting) want a commandable board without
 * the campaign, and this is the sanctioned way to get one.
 */
export async function openSandbox(page: Page): Promise<void> {
  await openBattlefield(page);
  await openScenario(page, "sandbox");
  await expect(page.getByTestId("demo-battle")).toBeVisible();
}

/**
 * T214 — switch the Orders band to a family of orders.
 *
 * The band shows one family at a time (Actions, Volleys, General Orders, Cards,
 * Sortie) and only lists the families the soldier has. A spec that wants a
 * Volley opens the Volleys tab, which is what a player does.
 */
export async function openOrderTab(
  page: Page,
  tab: "actions" | "volleys" | "orders" | "cards" | "sortie",
): Promise<void> {
  const strip = page.getByTestId(`order-tab-${tab}`);
  if ((await strip.count()) > 0) {
    await strip.click();
  }
}
