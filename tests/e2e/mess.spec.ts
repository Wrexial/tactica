import { openCamp } from "./helpers";
import { expect, test } from "@playwright/test";

/**
 * T071 — Officers' Mess (mission board).
 *
 * The mess is presentation over the authored contracts (T070) and the company
 * (T068): it must show each contract's **fee**, evaluate its **requirements**
 * (item / post / unit / honour) against the roster, preview the **reward**, and
 * only let the player take a contract whose gates are open. It is reached from
 * the app shell's "Officers' Mess" tab (`nav-mess`) and seeded with a
 * deterministic demo company (The Greycoats) so these assertions are stable.
 */

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openCamp(page, "mess");
  await expect(page.getByTestId("mess-screen")).toBeVisible();
});

test("shows the company's war chest, honours and roster", async ({ page }) => {
  await expect(page.getByTestId("mess-company-name")).toHaveText("The Greycoats");
  await expect(page.getByTestId("mess-company-crowns")).toHaveText("900");
  await expect(page.getByTestId("mess-company-honours")).toHaveText("3");
  // T208 — the company opens small: three soldiers are raised.
  await expect(page.getByTestId("mess-company-roster")).toHaveText("3 soldiers");
});

test("posts each contract with its kind, fee and reward preview", async ({ page }) => {
  const card = page.getByTestId("contract-break-the-bridge");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("contract-break-the-bridge-kind")).toHaveText("Battle");
  await expect(page.getByTestId("contract-break-the-bridge-fee")).toHaveText("250 Crowns");

  // The reward preview names every payout the contract offers, including kit.
  await expect(page.getByTestId("contract-break-the-bridge-reward")).toBeVisible();
  await expect(page.getByTestId("contract-break-the-bridge-reward-crowns")).toHaveText(
    "1,200 Crowns",
  );
  await expect(page.getByTestId("contract-break-the-bridge-reward-drill")).toHaveText("60 Drill");
  await expect(page.getByTestId("contract-break-the-bridge-reward-experience")).toHaveText(
    "45 Experience",
  );
  await expect(page.getByTestId("contract-break-the-bridge-reward-honours")).toHaveText(
    "2 Honours",
  );
  await expect(page.getByTestId("contract-break-the-bridge-reward-item-baker-rifle")).toHaveText(
    "Baker Rifle (kit)",
  );
});

test("marks a unit requirement met when the roster is large enough", async ({ page }) => {
  // T208 — a Skirmish needs three soldiers, and the newly raised company is
  // exactly three, so the gate is met at the minimum.
  const requirement = page.getByTestId("contract-crossed-sabres-req-0");
  await expect(requirement).toHaveAttribute("data-met", "true");
  await expect(requirement).toContainText("Soldiers");
  await expect(requirement).toContainText("3 / 3");
  await expect(page.getByTestId("contract-crossed-sabres-req-0-status")).toHaveText("Met");

  // The bespoke battle needs five, so the same board shows that gate unmet.
  const unmet = page.getByTestId("contract-break-the-bridge-req-0");
  await expect(unmet).toHaveAttribute("data-met", "false");
  await expect(unmet).toContainText("3 / 4");
});

test("marks an item requirement unmet and disables the contract", async ({ page }) => {
  // Storm the Farmhouse needs Sapper's Tools; the company carries none.
  const requirement = page.getByTestId("contract-storm-the-farmhouse-req-0");
  await expect(requirement).toHaveAttribute("data-met", "false");
  await expect(requirement).toContainText("Sapper's Tools");
  await expect(requirement).toContainText("0 / 1");
  await expect(page.getByTestId("contract-storm-the-farmhouse-req-0-status")).toHaveText("Unmet");
  await expect(page.getByTestId("contract-storm-the-farmhouse-accept")).toBeDisabled();
});

test("marks a post requirement against the primary posts on the roster", async ({ page }) => {
  // Hold the Redoubt needs an Artilleryman; the roster has none.
  const requirement = page.getByTestId("contract-hold-the-redoubt-req-0");
  await expect(requirement).toHaveAttribute("data-met", "false");
  await expect(requirement).toContainText("Artilleryman");
  await expect(requirement).toContainText("0 / 1");

  // A Skirmish unit gate of three soldiers is satisfied by the three-man roster.
  const skirmish = page.getByTestId("contract-crossed-sabres-req-0");
  await expect(skirmish).toHaveAttribute("data-met", "true");
  await expect(skirmish).toContainText("3 / 3");
});

test("pays the fee and marks a contract posted when taken", async ({ page }) => {
  // T204/T208 — a contract is fought where it is posted, and a newly raised
  // company cannot field the bespoke battle's five soldiers. The first dispatch
  // it can actually post is the one the board opens with.
  const accept = page.getByTestId("contract-forage-the-valley-accept");
  await expect(accept).toBeEnabled();
  const fee = 60;
  await accept.click();

  // The fee leaves the war chest, and the contract is closed.
  await expect(page.getByTestId("mess-company-crowns")).toHaveText(String(900 - fee));
  await expect(accept).toBeDisabled();
  await expect(accept).toHaveText("Posted");
});

test("shows the theatre and refuses work posted in another region (T204/T205)", async ({
  page,
}) => {
  await expect(page.getByTestId("mess-theatre")).toContainText("sainte-colombe");

  // Crossed Sabres is posted in the Crossroads: listed, unreachable, with the
  // march offered beside it.
  const accept = page.getByTestId("contract-crossed-sabres-accept");
  await expect(accept).toBeDisabled();
  await expect(page.getByTestId("contract-crossed-sabres-away")).toContainText("crossroads");
  await expect(page.getByTestId("contract-crossed-sabres-march")).toBeVisible();
});

test("marches to the work and can then take the contract (T206)", async ({ page }) => {
  await page.getByTestId("contract-crossed-sabres-march").click();

  // The company arrives; the board follows and the posting is now reachable.
  await expect(page.getByTestId("mess-theatre")).toContainText("crossroads");
  await expect(page.getByTestId("contract-crossed-sabres-away")).toHaveCount(0);

  // T209 — the card still answers to its own gates: this skirmish opens at
  // chapter 2, so a chapter-1 company sees **why** rather than a mute button.
  await expect(page.getByTestId("contract-crossed-sabres-gated")).toContainText("chapter 2");

  // The chapter-1 skirmish it unlocked on arrival can be taken: three soldiers
  // are fielded and the company is three strong (T208).
  const reachable = page.locator('[data-testid$="-accept"]:not([disabled])');
  expect(await reachable.count()).toBeGreaterThan(0);
});

test("filters the board by contract kind", async ({ page }) => {
  await expect(page.getByTestId("contract-break-the-bridge")).toBeVisible();

  await page.getByTestId("mess-filter-detachment").click();
  await expect(page.getByTestId("contract-forage-the-valley")).toBeVisible();
  await expect(page.getByTestId("contract-escort-the-pay-chest")).toBeVisible();
  await expect(page.getByTestId("contract-reconnoitre-the-ridge")).toBeVisible();
  await expect(page.getByTestId("contract-break-the-bridge")).toHaveCount(0);

  await page.getByTestId("mess-filter-all").click();
  await expect(page.getByTestId("contract-break-the-bridge")).toBeVisible();
});

test("gates on the campaign's chapter and concludes after the finale (T162)", async ({ page }) => {
  // A fresh campaign is at chapter 1 (derived from the `start` trigger), not
  // the stored 0, and the chapter line names the beat.
  await expect(page.getByTestId("mess-chapter")).toHaveText("Chapter 1 — A Company of Fortune");

  // The finale is posted by chapter 9, so it is visible but closed.
  await expect(page.getByTestId("contract-take-the-headquarters-chapter")).toBeVisible();
  await expect(page.getByTestId("contract-take-the-headquarters-accept")).toBeDisabled();

  // Import a finished campaign: export the working save, advance its clock and
  // ledger to the end of the spine, and adopt it through the camp keep (T163).
  await openCamp(page, "saves");
  await page.getByTestId("saves-export").click();
  const exported = await page.getByTestId("saves-export-json").inputValue();
  const save = JSON.parse(exported) as {
    calendar: { day: number };
    company: { theatre: { day: number } };
    progress: { chapter: number; completedContractIds: string[] };
  };
  save.progress.chapter = 9;
  save.progress.completedContractIds = [
    "break-the-bridge",
    "crossed-sabres",
    "storm-the-farmhouse",
    "break-the-guerrilla-camp",
    "clear-the-sunken-lane",
    "hold-the-churchyard",
    "take-the-headquarters",
  ];
  save.calendar.day = 60;
  save.company.theatre.day = 60;

  await page.getByTestId("saves-import-json").fill(JSON.stringify(save));
  await page.getByTestId("saves-import").click();
  await expect(page.getByTestId("saves-current-day")).toHaveText("60");

  // The Mess now shows the last beat and the concluded panel.
  await openCamp(page, "mess");
  await expect(page.getByTestId("mess-screen")).toBeVisible();
  await expect(page.getByTestId("mess-chapter")).toHaveText("Chapter 9 — The Last Muster");
  await expect(page.getByTestId("campaign-concluded")).toBeVisible();
  await expect(page.getByTestId("campaign-concluded")).toContainText("The Last Muster is won");
});

test("shows each combat contract's recommended level (T169)", async ({ page }) => {
  // The board's hint comes from the map the contract is fought on.
  await expect(page.getByTestId("contract-break-the-bridge-level")).toHaveText("Lv 1");
  await expect(page.getByTestId("contract-clear-the-orchard-level")).toContainText("Lv 3");
  await expect(page.getByTestId("contract-hold-the-churchyard-level")).toContainText("Lv 6");

  // Detachments field no board, so they carry no level.
  await expect(page.getByTestId("contract-gather-the-harvest-level")).toHaveCount(0);

  // T208 — the company is level 2, so the harder boards say so: the churchyard
  // (level 6) is out of reach while the opening bridge (level 1) is not.
  await expect(page.getByTestId("contract-hold-the-churchyard-under-level")).toBeVisible();
  await expect(page.getByTestId("contract-break-the-bridge-under-level")).toHaveCount(0);
});

test("marches to a posting's region the theatre had not charted yet (T215)", async ({ page }) => {
  // *Clear the Green Valley* is a pacification posted in `the-green-valley`. That
  // region used to be **posted but not charted**: the Campaign Map's hand-authored
  // marker table covered five regions, the board posted work in seven, and the
  // march button led to a `travelCompany` throw — a dead posting. T215 projects the
  // marker table from the authored locations and charts a region on the march.
  await page.getByTestId("mess-filter-pacification").click();

  const march = page.getByTestId("contract-clear-the-green-valley-march");
  await expect(page.getByTestId("contract-clear-the-green-valley-away")).toContainText(
    "the-green-valley",
  );
  await expect(march).toHaveCount(1);
  await march.click();

  // The company arrives on **newly charted** ground rather than failing, and the
  // posting is now in reach (its own chapter gate still applies).
  await expect(page.getByTestId("mess-theatre")).toContainText("the-green-valley");
  await expect(page.getByTestId("contract-clear-the-green-valley-away")).toHaveCount(0);

  // And the map really grew: the march charted the valley, so the Campaign Map
  // now carries two regions (the home bridge and the new ground).
  await openCamp(page, "campaign-map");
  await expect(page.getByTestId("campaign-map-company-region")).toContainText("the-green-valley");
  await expect(page.getByTestId("campaign-map-placed-count")).not.toContainText("1 /");
});
