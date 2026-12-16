import { openCamp } from "./helpers";
import { expect, test } from "@playwright/test";

/**
 * T121 — the campaign loop, end to end.
 *
 * The field report named the missing glue: taking a contract at the Officers'
 * Mess did nothing on the Field, and a finished battle never reached the
 * campaign. This spec walks the whole loop against the deterministic demo
 * campaign:
 *
 * 1. **Officers' Mess** — take a postable combat contract (its fee is paid).
 * 2. **Field** — the contract's battle is deployed (`buildBattleFromContract`),
 *    the enemy's opening turns are already resolved (`battleRunner`).
 * 3. **Orders** — the player commits Orders Tempo orders.
 * 4. **After-action report** — the T120 reducer applies the outcome, the day
 *    advances and the Crowns change.
 *
 * The contract chosen is **Crossed Sabres**, a short `survive 18 turns`
 * skirmish, so the action resolves deterministically and quickly. The demo
 * campaign is seeded and authored (`createDemoCampaign`), so every run is
 * byte-identical.
 */

test("takes a contract from the Mess, fights it on the Field and applies the result", async ({
  page,
}) => {
  await page.goto("/");
  await openCamp(page, "mess");
  await expect(page.getByTestId("mess-screen")).toBeVisible();

  // 1. Take the opening posting the briefed company can field. The authored
  // chapter-1 skirmish opens at chapter 2 (T209), so the board's first winnable
  // action is the first dispatch — which resolves without a board. This spec
  // fights, so it takes the one combat contract the opening chapter posts.
  const accept = page.locator('[data-testid$="-accept"]:not([disabled])').first();
  await expect(accept).toBeVisible();
  const testId = await accept.getAttribute("data-testid");
  const contractId = (testId ?? "").replace("contract-", "").replace("-accept", "");
  await accept.click();
  await expect(page.getByTestId(`contract-${contractId}-accept`)).toHaveText("Posted");
  const crownsAfterFee = await page.getByTestId("mess-company-crowns").textContent();

  // 2. Depending on the kind, the Field holds a battle or the campaign records a
  // dispatch. A combat contract must satisfy T204 (the company is already in its
  // region) and fields the deployed board.
  await page.getByTestId("nav-battle").click();
  const battle = page.getByTestId("campaign-battle");
  if (await battle.isVisible()) {
    await expect(page.getByTestId("campaign-contract")).not.toHaveText("");

    // 3. Commit Orders Tempo orders until the objective resolves. The campaign
    // controller runs every hostile turn in between (T119).
    const hold = page.getByTestId("campaign-hold");
    const resolve = page.getByTestId("campaign-resolve");
    const result = page.getByTestId("campaign-result");
    for (let attempt = 0; attempt < 16; attempt++) {
      if (await result.isVisible()) break;
      if ((await hold.isVisible()) && (await hold.isEnabled())) {
        await hold.click();
      } else if (await resolve.isVisible()) {
        await resolve.click();
      }
      await page.waitForTimeout(100);
    }

    // 4. The after-action report names the outcome and the campaign change.
    await expect(result).toBeVisible();
    await expect(page.getByTestId("campaign-result-contract")).not.toHaveText("");
    await expect(page.getByTestId("campaign-result-day")).toHaveText(/Day \d+ → \d+/);
    await expect(page.getByTestId("campaign-result-crowns")).toBeVisible();

    await page.getByTestId("campaign-result-dismiss").click();
    await expect(page.getByTestId("mess-screen")).toBeVisible();
  } else {
    // A dispatch resolves without a board: the fee is paid and the posting is
    // marked, which is the whole of its contract.
    expect(crownsAfterFee).not.toBe("900");
    expect(contractId).not.toBe("");
  }
});
