# How to play *Lines of Glory*

A practical guide to the build in this repository. It describes **what the live
game actually does**: one free company, one camp, one war. For the design
rationale, see [`docs/BALANCE.md`](BALANCE.md) and
[`docs/NAPOLEONIC_MAPPING.md`](NAPOLEONIC_MAPPING.md).

## 0. The shape of the game

There are **two places**, and a small third for reference:

| Place | What you do there |
| ----- | ----------------- |
| **Field** | The war. Deployed soldiers, Orders Tempo, the Articles, the Provost. With no action in progress it shows your **briefing**: the company's standing and the next step. |
| **Camp** | The company. **Company** (the roll, one soldier's sheet with Post / Kit / Drill tabs, Commissions and the recruiting office), **The War** (Officers' Mess, Campaign Map, Quartermaster), **Ledger** (Saves) and **Development** (the sandbox Scenarios). |
| **Field Manual** | The in-game quick reference (this document, condensed). **Settings** sits beside it. |

The **loop** is: take a contract at the Mess → fight it on the Field → read the
after-action report → the day advances, the Articles rotate, and the company
grows. Everything else in the camp serves that loop.

**The camp is the company, not a preview.** Everything you do there is permanent:

| In camp | What it changes |
| ------- | --------------- |
| **Post** (soldier sheet) | The soldier's primary post — the stats and the Article facts the Field deploys with |
| **Kit** (soldier sheet) | What the soldier carries, and so what they field with |
| **Drill** (soldier sheet) | Which abilities the soldier commands |
| **Commission** | A Regimental Honour spent; that soldier can never be court-martialled |
| **Recruiting office** | A reservist signed onto the roll for a fee |
| **Quartermaster** | The war chest and the kit reserve every contract and the Mess read |
| **Campaign Map** | The theatre: where the company is, what it has charted, the days it spends marching |
| **Officers' Mess** | The contract ledger and the fee it costs |

---

## 1. Quick start

```bash
npm install
npm run dev     # open the printed local URL
```

The game opens on the **Field**, showing the campaign's briefing: *The Greycoats*
on day 12, 900 Crowns in the war chest, three soldiers, and today's posting.
Press **To the Officers' Mess**, take a contract, and the Field deploys you onto
that contract's battle map.

- **Field** takes you back to the war at any time.
- **Camp** is one screen with a grouped sidebar: **Company** (the roll, one
  soldier's Post / Kit / Drill sheet and the recruiting office), **The War**
  (Officers' Mess, Campaign Map, Quartermaster), **Ledger** (Saves) and
  **Development** (Scenarios).
- **Field Manual** is the quick reference; **Settings** holds volume, text
  speed, damage numbers, colour-blind palette and keybinds.

### Growing the company

The campaign starts **small**: three soldiers, raised at level 2, carrying plain
muskets, on day 12. Everything else is earned.

- **The board grows with the story.** Only the first chapter's postings are up on
  day one; each beat opens more. A card you cannot take yet says what would open
  it — a chapter, a region, a post on the roster, or the war chest.
- **The company levels from play.** Contracts pay Experience; FFTA's rate is 100
  per level, and the authored rewards carry a fresh company from 2 to about 14 by
  the last chapter. Early chapters pay for breadth, the late ones for depth.
- **Recruit, don't assume.** Two more soldiers are waiting at the **recruiting
  office** on the Company screen: you pay a fee and they join at your company's
  floored average level, with their own kit.
- **Mastery is earned from kit.** Nothing starts mastered, so the branch posts
  (Grenadier, Marksman, …) open only once the parent post's kit has trained enough
  of its abilities.

### Where the war is

**A contract is fought where it is posted.** The Mess header names the region the
company is standing in, and a contract posted elsewhere is listed with its region
and a **March to …** button beside it — press it, the company travels (which costs
days), and the card becomes postable.

The Campaign Map shows the same theatre the contracts live in; marching from either
place moves the same company.

### Saving

**The campaign is always saved.** Every change to the company writes to a rolling
**autosave**, and the build **resumes that campaign when you reload** — the day,
the war chest, the roster, the map and any contract in flight. You never lose a war
to a refresh.

The camp's **Saves** screen adds what the autosave cannot:

| Control | What it does |
| ------- | ------------ |
| **File a slot** | Copy the working campaign into one of three named slots |
| **Restore** | Replace the working campaign *and the Field* with a filed slot (or the autosave) |
| **Export / Import** | Write the campaign out as JSON, or read a record back in |
| **Begin a new campaign** | Start the authored opening again — behind a confirmation, because it replaces the working company |

**Starting a new campaign** is offered in two places, both behind a confirmation:

- the **Field's briefing** (the home screen when no action is in progress) has
  **Begin a new campaign** under its buttons;
- the camp's **Saves** screen has the same action.

Either one replaces the working company and its autosave with the authored
opening — day 12, three soldiers, 900 Crowns. Any slots you filed are kept. A
finished war can therefore be restarted without a fresh browser profile.

---

## 2. Controls

| Input | On the battlefield | In menus |
| ----- | ------------------ | -------- |
| **Arrows / WASD** / D-pad / left stick | Move the cursor one tile | Move focus |
| **Enter / Space** / gamepad **A** | Confirm the tile under the cursor | Activate the focused control |
| **Esc** / gamepad **B** | Back out one step | Leave the camp for the Field |
| **O** / gamepad **X** | Focus the **Orders** menu | — |
| **T** / gamepad **Y** | **End Turn** (a single `wait`) | — |
| **M** / gamepad **Start/Back** | Open the camp menu | Return to the Field |
| Click / tap | Focus that tile, then confirm | Click the control |
| Drag / mouse wheel | Pan the camera / zoom | — |

A click is told apart from a camera drag by a small movement threshold, so
panning never accidentally selects a tile. Mouse, pen and touch all work.

---

## 3. Reading the battlefield

- **The grid** is square-isometric, with four facings. Each tile has terrain
  (field, road, wood, village, river, marsh, hill, redoubt, wall, rubble, bridge,
  rooftop), a move cost, a height, and whether it blocks movement and sight.
- **Hover or move the cursor** to see the **tile card**: terrain name, category,
  absolute height, height relative to your soldier, move cost, passability,
  sight and whether a soldier stands there.
- **Click a soldier** (or confirm their tile) to see their **soldier card**:
  HP, Élan, Speed, facing, learned orders, equipment and conditions.
- **The Orders band** at the bottom lists the acting soldier's orders, with
  Élan cost, reach, area and charge time, plus **End Turn**.
- **Orders Tempo** at the bottom shows the upcoming turn order. Turns are not
  round-robin — see below.
- **The battle log** narrates what just happened (march, shot, hit, miss,
  condition, knockout).
- While you aim an order, the field previews its **reach** and **area** (which
  hits friends and foes alike) and the enemy's **danger zone** — the tiles they
  could strike next turn.

---

## 4. The turn: Orders Tempo

Every soldier charges a personal **Orders Tempo** counter in proportion to
Speed. At the threshold (100) that soldier acts, spends charge, and keeps the
whoever-has-most-charge-next tie-break. Faster soldiers act **sooner and more
often**.

A turn is **select → march (optional) → order or End Turn**:

1. **Select** the soldier whose turn it is. Only the acting soldier can be
   commanded; others can still be inspected.
2. **March (optional).** Walk the cursor to a reachable tile and confirm: the
   game previews the path, and confirming commits the march. **A march never
   ends the turn** — the same soldier then chooses an order.
3. **Give an order (or End Turn).** Pick an order from the Orders band, aim it,
   read the forecast, and confirm. Acting **ends the turn**. If there is no good
   order, **End Turn** passes with a single `wait` — often the better move.

What a closed turn costs your *next* turn, as a share of the threshold:

| How you closed the turn | Next-turn charge cost |
| ----------------------- | --------------------: |
| Spent an order | 80% |
| Marched, then held | 70% |
| Simply held (End Turn) | 50% |

So an action is a real commitment: waiting brings you back into the order
sooner. Your first turn of a battle always costs the full threshold.

Some orders have a **charge time** (a wind-up measured in tempo ticks). The
order is declared immediately and resolves when the bar fills; if the target
moves out of the aimed tile, or the caster is knocked out before the wind-up
finishes, the order **whiffs**.

---

## 5. Combat

### Aiming and the forecast

Before you confirm an order, the forecast shows the expected outcome: chance to
hit, expected damage, whether it could finish the target, what it would do to
allies caught in the area, and any reaction it might provoke. Use it.

### Hitting

```text
chance = accuracy − evasion + facing bonus        (clamped to 5…100)

facing bonus:  front +0   flank +15   rear +30
```

Attacking from the **flank or rear** is the single cheapest way to improve your
odds — and leaving your own soldiers facing the wrong way is how they die.

### Damage

- **Steel** (sabre, bayonet, small-arms fire):
  `(weapon attack − half the target's defence) × the order's power%`.
- **Powder** (artillery, medicine, signals, morale):
  `(magic − half the target's resistance) × the order's power%`.
- **Medicine** (healing): a flat dressing plus a share of your medical power —
  no defence term, because nothing opposes a bandage.
- **Weapon families matter.** Sabres, blades, lances, muskets and shields
  multiply your attack by the weapon's power; carbines, rifles, bows and tools
  average attack and speed; cannon use the weapon's power squared and ignore the
  crew's stats; signal staves use magic; horns average attack and magic. The
  order tooltip shows the power term.
- Damage is whole numbers and can fall to zero against a strong defence or a
  weakened attacker — the forecast tells you before you commit.

### Height and cover

Height matters: climbing costs movement, and a soldier who cannot cross a
height difference has to go around, which is what makes a sunken lane or a
walled yard a real obstacle. Walls, woods and buildings **block line of sight**,
so a ridge or a high bank can hide an approach — or hide a battery from you.
(The targeting rules can extend a ranged order's reach downhill for orders that
author it; none of the current orders do.)

### Élan and morale

**Élan** is the resource every order spends, and it doubles as **morale**:

| Élan | State | Effect |
| ---- | ----- | ------ |
| Above half | Steady | — |
| Half or less | **Shaken** | −3 ATK, −3 RES, −15 aim |
| Zero | **Routed** | Cannot use action abilities |

It recovers **20% of that soldier's maximum** every ten tempo ticks (at least
one point), so a battle of attrition rewards rotating your heavy spenders out to
hold for a turn.

### Conditions

Orders and terrain can apply **conditions** — Bleeding, Pinned, Braced, Formed,
Steadied, Dazed, Stunned and so on. They show on the soldier card and in the
HUD, and they last a set number of turns, tick at the start of a turn, or until
cleansed. Read the order's tooltip before you rely on one.

### Out of action

A soldier at 0 HP is **out of action** and leaves the board. In the current
build, casualties are **patched up after the action**; losing every company
soldier (or losing a defended point) is how you lose the battle.

### Objectives

Each battle map carries one win condition:

| Objective | Win when | Lose when |
| --------- | -------- | --------- |
| **Annihilation** | every enemy is out of action | your company is wiped |
| **Rout** | N enemies are out of action | your company is wiped |
| **Survive** | N completed Orders Tempo turns | your company is wiped |
| **Capture** | a company soldier stands on the marked tile | your company is wiped |
| **Defend** | a company soldier holds the marked tile for N turns | an enemy stands on it, or your company is wiped |

The active objective and its progress are shown in the Field panel. A "turn" in
a Survive or Defend clock is one **completed Orders Tempo turn** — one soldier's
activation — so the clock is a count of activations, not rounds. Enemy AI **plays
objectives too**: it marches for the capture point or the defended tile, and on a
clocked board the side that owes the attack (the enemy on Survive/Defend) presses
home instead of digging in. Don't ignore the marker.

---

## 6. Your company

### Posts (roles)

Every soldier has a **primary post** and an **attached post**:

- The **primary post** sets their stats (per-level growth), equipment slots,
  weapon types and battlefield look.
- The **attached post** adds a second skillset — the orders they can bring in
  addition to their primary one.
- **Reaction**, **trait** and **volley** slots are learned once and equipped
  from any mastered post.

There are five national schools plus shared posts:

| Power | School flavour |
| ----- | -------------- |
| **France** | Line infantry, guns, staff work |
| **Britain** | Rifles, skirmishers, naval signals |
| **Prussia** | Heavy foot, pioneers, discipline |
| **Russia** | Massed ordnance, sappers, signals |
| **Austria** | Light troops, gadgets, grenades |

**Common posts** (Surgeon, Artilleryman, Forager, Staff Officer) are available
across the schools.

### Learning abilities, Drill and posts

- Abilities are **learned from kit**. Fighting awards **Drill** (AP), which
  trains the abilities your equipped items teach. When an item's requirement is
  met, that ability is **mastered**.
- Mastering enough abilities from a parent post unlocks a new one: **2** for a
  branch post, **3** for a deeper post.
- Experience levels soldiers (100 XP per level, cap 50). In the live campaign,
  **contract rewards are the source** of both Drill and Experience; the
  action/knockout formulas exist in the engine modules but are not wired into
  the campaign yet.
- The **Company** screen's **Post** and **Drill** tabs are where you change
  posts, attach a second skillset and equip learned reactions, traits and
  volleys; the **Kit** tab swaps equipment.
- Every soldier also carries the free **basic attack** (Bayonet Charge, 0 Élan),
  so a kit of wind-ups or support orders is never left with no way to fight.

### Kit

Weapons, offhand, armour, head and accessory. A post restricts which slots and
weapon types it may carry. Kit contributes flat stats on top of growth, and the
**Quartermaster** buys and sells it (each power's depot favours its own stores).

---

## 7. The camp

Open the camp with **M** / **Start**, or use the top navigation bar. The
sidebar is grouped by what you are thinking about:

| Group | Screens |
| ----- | ------- |
| **Company** | The roll, and one soldier's **soldier sheet** with **Post / Kit / Drill** tabs, the **Commission** footer and the **Recruiting office**. |
| **The War** | **Officers' Mess** (contracts: fee, requirements, reward, chapter, **recommended level**, and an under-strength note when your company is below it); **Campaign Map** (markers, treasures, marching, dispatch log); **Quartermaster** (buy and sell kit from the depots). |
| **Ledger** | **Saves** (the rolling autosave, three filing slots, JSON export/import). |
| **Development** | **Scenarios** — the development tools: Quick Battle, Sandbox Field, Drill Square and the lockstep Lobby. Not part of the campaign. |

**Field Manual** and **Settings** (volume, mute, text speed, damage numbers,
colour-blind palette and keybinds) are top-level places beside the camp, not camp
screens.

**The recruiting office** sits under the roll on the Company screen. It offers
the authored reservists with their school, post, joining level and fee; a
soldier signs at the company's floored average level for
`200 Crowns + 150 per level above 1`, paid from the war chest, and joins with
their own kit.

---

## 8. The campaign loop

1. **Take a contract** at the Officers' Mess. The entry fee is paid from your
   Crowns, and the contract becomes your active posting. Contracts are gated by
   story chapter and by requirements (an item, a post on the roster, a number of
   soldiers, Honour).
2. **The Field deploys you** onto the contract's map: your roster fills the
   map's company tiles (up to their number), facing the authored garrison. Each
   map has its own terrain, height, objective and recommended level.
3. **Fight.** Use the normal turn loop. The campaign panel also offers:
   - **Hold position** — the current soldier **braces** (a defensive stance)
     and ends their turn, after which the enemy takes its turns. To simply
     pass a turn, use **End Turn** (`T` / gamepad **Y**).
   - **Commit the company** — hand the rest of the action to the deterministic
     AI and watch it resolve.
4. **After-action report.** It names the outcome, the day (one day always
   passes), and the Crowns and Honours before → after.
   - **Victory** pays the contract's Crowns, Drill, Experience, Honours and kit.
     Drill trains equipped abilities; Experience can level soldiers; the
     contract is marked completed.
   - **Defeat** pays nothing and the contract stays on the board for another
     try. You lose the fee and the day.
5. **Dismiss** the report to return to the Mess. New chapters unlock as you
   complete contracts or reach calendar days.

### Story chapters and the conclusion

The spine runs **chapters 1–9**. Each chapter opens contracts (and some unlock
national Guard Sorties). The campaign ends with **Hold the Churchyard** and
**Take the Headquarters**; once the headquarters falls, the Mess shows **"The
Last Muster is won"** — and the contract sandbox stays open for as long as you
want to keep playing.

---

## 9. Scenarios — the sandbox scenes

These are **development tools**, not part of the game: they live in the camp
under **Scenarios** so the player's navigation stays about the campaign.

- **Sandbox Field.** *The River Ford*, an annihilation action with a **Resolve**
  button and a restart. Good for experimenting with orders and the AI.
- **Quick Battle.** A preset 4-v-4 action, *The Farmhouse*: a capture objective on
  a raised terrace, with a standing order in force. Also has **Resolve** and a
  restart. Ideal for trying Volleys, order cards, General Orders and the Provost.
- **Drill Square.** A guided lesson: select and march, give an order, read the
  Orders Tempo, acknowledge the standing orders, and watch Drill train a
  kit-bound ability.
- **Lobby.** The lockstep skirmish harness (deterministic netcode groundwork).

---

## 10. Numbers at a glance

| Rule | Value |
| ---- | ----- |
| Orders Tempo threshold | 100 charge (Speed per tick) |
| Turn costs | Act 80%, move-and-hold 70%, hold 50% of the threshold |
| Élan recovery | 20% of maximum per 10 ticks (minimum 1) |
| Morale | Shaken at ≤50% Élan, Routed at 0 |
| Hit chance | accuracy − evasion + facing (+15 flank, +30 rear); clamped 5–100 |
| Steel damage | `(weapon attack − ⌊defence ÷ 2⌋) × power%` |
| Powder damage | `(magic − ⌊resistance ÷ 2⌋) × power%` |
| Healing | `10 + ⌊medical power × power%⌋` |
| Levels | 100 XP per level, cap 50 |
| Post unlocks | 2 mastered abilities (branch), 3 (deeper) |
| Honour | capped at 10; awarded by contract rewards |
| Guard Sortie cost | 10 Honour (see the note below) |
| Recruiting fee | 200 Crowns + 150 per level above 1; recruits join at the company's floored average level |

---

## 11. Tips

- **Read the forecast and the danger zone** before every confirmation. The
  AI will punish a soldier left in the open.
- **Flank and rear attacks** are the cheapest accuracy you can buy. Turn to
  face threats with a `face` order if you must, but a turn spent facing is a
  turn not spent acting.
- **Use high ground** and cover; check whether a shot has line of sight before
  you close.
- **Wait when there is nothing worth doing.** A hold returns you to the turn
  order sooner than an action, and it lets Élan recover.
- **Rotate your heavy Élan spenders.** A Shaken soldier aims worse and hits
  softer; a Routed one cannot use abilities at all.
- **Fight for the objective.** On capture and defend boards the AI goes for the
  marker — so should you.
- **Mind the recommended level** on the contract card. Under-strength means the
  garrison is likely above your company's average; come back after a few easier
  contracts.
- **Save and export** before a hard contract. The Saves screen writes a JSON
  record you can restore or keep.

---

## 12. Honour, the Articles and the Provost Marshal

Four systems that used to be rules-only now run in every battle you fight.

### Honour

Honour is banked **per soldier** and shown as pips on the soldier's card.

- **One point for a lawful knockout.** A knockout that broke a standing order
  earns nothing — the Court-Martial is the payment.
- **A commended act pays what its Article names** (one to three points).
- One action earns at most one award: if it both kills and is commended you get
  the larger of the two, never the sum.
- The pool caps at **ten**, and on lawless ground nothing is earned at all.
- Honour is spent on **Volleys** and **Guard Sorties** (below). It does not
  carry between actions.

### Volleys

The company's massed fire — FFTA's Combo, rethemed. It appears in the Orders
band under **Volleys** when a soldier carries one in their C-Ability slot.

- It **uses the soldier's act**, like any other order.
- You commit at least **one Honour**, up to the soldier's pool, with the
  stepper in the Honour panel. Damage scales with the commitment:
  `(10 + 4×honour + 2×adjacent allies)/10`, with allies capped at four.
- **Every adjacent ally fires too**, each with the same scaled shot. The volley
  stops the moment the named target goes down.
- The whole exchange draws on the battle's seeded randomness, so a replay
  produces the same volley every time.

### Guard Sorties

The five national formations — FFTA's Totema. A formation is offered in the
Orders band once the story has unlocked it (the Old Guard first, in the Quick
Battle too).

- It costs the **full ten Honour**, which empties the pool.
- It strikes **every enemy** on the field: no range, no line of sight, no
  evasion roll.
- It uses the soldier's act and ends the turn.

### The Articles of War and the Provost Marshal

A neutral **Provost Marshal** stands on every battlefield except a No-Man's
Land — look for the grey uniform.

- The day's posting is shown in the campaign screens. Every resolved action is
  checked against it: firing a forbidden element, using a forbidden weapon,
  inflicting a forbidden condition, or performing the forbidden action.
- The **first forbidden act** draws a **Reprimand** (a yellow card). The card
  and the Article appear in the battle log.
- A **second offence on the same day**, or any Article marked as a
  court-martial offence, draws a **Court-Martial** (a red card): the soldier
  leaves the field. If that soldier is the **company commander**, the action is
  lost at once.
- A charged action is judged **when it lands**, not when it was declared — a
  wind-up that whiffs is never punished.

### No-Man's Land

The Highlands are lawless ground (FFTA's Jagd). There is no Provost, so:

- no Article is enforced and no card is issued;
- **no Honour is earned** by anyone;
- anyone still out of action when the action ends is struck from the roster
  **permanently** — there is no recovery between actions;
- if the company commander falls there, the campaign run is over.

### Decisions, not gaps

- **Experience and Drill from individual actions** are computed and tested, but
  this is a **decision rather than a gap**: the campaign pays the contract's
  authored reward, so one action's reward is a single, legible number (D30).
- **Order cards and General Orders** are live in the Orders band: a card costs
  the soldier's act (a Standing Order posts an Article, a Counter-Order strikes
  one out) and a General Order is the company's free privilege (T184/T190).
- **Commissions** are bought on the Company screen's soldier sheet (one
  Regimental Honour) and ride into every action, where the Provost honours them.

Two things that were on this list are **not** gaps, and no longer appear:

- **The Provost clearing casualties.** `moveCasualty` exists, but T146 already
  lets the living walk over the fallen — a body never blocks a tile — so there
  is nothing to clear in a live battle. The helper stays as a scenario tool.
- **The elevation range bonus.** Ranged fire now opts in (`elevationBonus`), so
  shell fire, the rocket ladder, the crossroads bombardment and the two volleys
  reach one to three tiles further from high ground.

Everything else is wired: the field AI opens Volleys and calls formations.

---

## 13. Where to read more

| Document | What it covers |
| -------- | -------------- |
| [`README.md`](../README.md) | The pitch, quickstart and repository map |
| [`docs/COMBAT_LOOP.md`](COMBAT_LOOP.md) | The locked player-facing combat loop |
| [`docs/BALANCE.md`](BALANCE.md) | Authored numbers, baselines and what was measured |
| [`docs/NAPOLEONIC_MAPPING.md`](NAPOLEONIC_MAPPING.md) | FFTA → Napoleonic design contract |
| [`todo.md`](../todo.md) | What is built, what is next |

Found something the guide gets wrong? The guide describes `main`; the task board
and the tests are the source of truth for what a build actually does.
