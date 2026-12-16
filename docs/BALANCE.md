# Balance decisions

This page is the single record of the **authored numbers** that the reference
mirror does not provide (or provides ambiguously), plus the reference facts we
did choose to keep. It exists because `agents.md` §3 says derived numbers must
be re-authored as our own data, and §10 says "verify, don't assume" — so every
decision below states what the wiki actually documents, what we chose, and where
the number lives.

Decision ids continue `docs/NAPOLEONIC_MAPPING.md` §14 (`D0`–`D15`).

| Status | Meaning |
| ------ | ------- |
| ✅ documented | The mirror states the rule; we keep it (re-authored as data). |
| ⚠️ ambiguous | The mirror contradicts itself; we picked one reading and say why. |
| ❌ absent | The mirror has no rule; the value is entirely ours. |

---

## D16 — Steel and Powder damage (T033/T034)

- **Reference:** ✅ documented, with one ⚠️ garbled line.
  `docs/wiki/pages/Attack_(command).md` gives `base = WeaponAtk −
  floor(TargetWeaponDef / 2)`, then `damage = base × Power / 100`.
  `docs/wiki/pages/Magic_(command).md` gives the same shape for magic. The
  physical page then adds a one-line "final formula" that multiplies by
  `weapon att/100` and adds `caster strength`.
- **Decision:** trust the step-wise prose. The one-liner double-counts both the
  weapon (already in `WeaponAtk`) and Strength (already folded into the
  equipment-derived attack upstream in `stats.ts`).
- **Values:** `defenseDivisor: 2`, `powerDivisor: 100` for both channels, kept
  as **separate** data so Steel and Powder can diverge later.
- **Lives in:** `STEEL_FORMULA`, `POWDER_FORMULA` in
  `src/engine/rules/damage.ts`.
- **Retune:** the two divisors are the main lethality knobs (D11). Changing
  `defenseDivisor` alone shifts every damage value; changing `powerDivisor`
  rescales per-ability `power` instead.

## D17 — Medicine (healing) (T036)

- **Reference:** ❌ absent. `White_Magic_(Tactics_Advance).md` lists ability
  `Power` values (Cure 40, Cura 60, Curaga 80) but no formula anywhere in the
  mirror.
- **Decision:** authored formula with the same `Power/100` convention as damage
  so content tunes uniformly, but no defence term (nothing opposes a bandage)
  and a small flat base so a weak dressing is still worth a turn:
  `heal = 10 + floor(MedicalPower × Power / 100)`.
- **Lives in:** `HEALING_FORMULA`, `computeHealing` in
  `src/engine/rules/damage.ts`.
- **Retune:** `flatHeal` sets the floor of early-game healing; `powerDivisor`
  sets how fast medicine scales with the `mag` stat.

## D18 — Weapon-family offense (T035)

- **Reference:** ✅ documented for the *Final Fantasy Tactics* parent game, not
  FFTA: `PA × WP` (swords/spears), `(PA + Spd)/2 × WP` (knives/bows),
  `MA × WP` (staves), `(PA + MA)/2 × WP` (instruments), `WP²` (guns).
- **Decision:** model the families as **data-driven weights** — `atkWeight`,
  `spdWeight`, `magWeight`, `offenseDivisor`, `weaponPowerMode` — rather than a
  hard-coded switch, and run every family through the D16 kernel.
- **Values:** the five authored family formulas in `src/data/weapons.ts`
  (`MELEE_FORMULA`, `PRECISION_FORMULA`, `ARCANE_FORMULA`, `SUPPORT_FORMULA`,
  `ORDNANCE_FORMULA`).
- **Retune:** per-family weights; changing one family does not touch the shared
  defence subtraction.

## D19 — Orders Tempo (T019/T148)

- **Reference:** ✅ the FFTA section of `docs/wiki/pages/Charge_time.md`:
  each tick a unit's CT rises by Speed (×2 Haste, ÷2 Slow, rounded down); at
  ≥1000 the unit acts; **after** the turn CT is set to 500, then lowered by 300
  if it acted or 200 if it moved.
- **Decision:** scale the 1000-point clock to a **100-point threshold** for
  legible integers (`agents.md` §7). Charge is spent at the **start of the next
  turn**, keeping the overshoot as progress. The post-turn reading becomes the
  cost of the *closed* turn:
  - **act** — 80% of threshold (FFTA's 200/1000 remaining),
  - **move then close** — 70% (300/1000),
  - **hold** — 50% (500/1000),
  - **first turn** — full threshold (no closed turn to price yet).
- **Determinism:** same-charge ties break by **charge descending, then unit id
  ascending**; the scheduler consumes no randomness (the RNG rides inside the
  state for combat rolls only).
- **Charge times:** `chargeTime` is authored per ability (e.g. 15–20 ticks in
  `src/data/abilities/`) — FFTA has no ability charge times, so these are ours.
- **Lives in:** `TEMPO_THRESHOLD`, `TEMPO_TURN_COSTS`, `turnCostFor`,
  `recordTurnCost`, `spendTurn` in `src/engine/turn.ts`; the turn closure that
  records the cost is `step` in `src/engine/battle.ts`.
- **Retune:** the three percentages set how much a wait is worth; the threshold
  sets overall battle pace; per-ability `chargeTime` sets how telegraphed heavy
  actions are.

## D20 — Élan recovery and morale (T040/T149)

- **Reference:** ❌ absent for FFTA — the `MP_(stat).md` FFTA section is an empty
  stub. The **A2** section documents 0 MP at battle start, +10 MP per turn, ×2
  with MP Channeling; we do not copy A2 directly.
- **Decision:** recovery is a **share of each soldier's maximum pool** — 20%
  (floor, minimum 1) every 10 tempo ticks, roughly one step per turn at the
  reference Speed range. A flat amount would refill a small pool faster in
  relative terms and make the morale thresholds fire at different rates for the
  same play. Élan starts **full**.
- **Morale:** **Routed** at 0 Élan; **Shaken** at or below **50%** of maximum;
  otherwise steady. Morale is derived from the pool, never stored separately.
- **Shaken penalty:** `atk −3`, `res −3`, `hitModifier −15`. The first authored
  value was `atk −10`, which the T152 baseline caught zeroing a low-strength
  soldier's damage entirely (`atk 15 − 10` vs `def 8` → `1 × 90/100 = 0`), so
  two Shaken soldiers could never hurt each other and the battle stalled at the
  turn cap. The smaller flat penalty still bites, but a landed blow is not
  erased.
- **Lives in:** `ELAN_REGEN_RATIO_PERCENT`, `ELAN_REGEN_INTERVAL_TICKS`,
  `SHAKEN_ELAN_RATIO`, `DEFAULT_ELAN_REGEN_SCHEDULE`, `regenAmountFor` in
  `src/engine/rules/elan.ts`.
- **Retune:** the ratio sets how freely abilities can be spent; the interval
  sets how much a fast soldier benefits; the Shaken ratio sets how punishing a
  short fight is.

## D21 — Post unlock thresholds (T046)

- **Reference:** ✅ the *shape* is documented (`Final_Fantasy_Tactics_Advance_
  jobs.md`: a job unlocks by mastering N abilities from another job); the counts
  per FFTA job are not mirrored cleanly.
- **Decision:** authored **two tiers**: a branch post needs **2** mastered
  abilities from its parent post, a deeper post needs **3**. Starting posts
  have no requirement. Each post's `requires` is data, not logic.
- **Lives in:** `requires` in `src/data/posts/*.ts`;
  `meetsPostRequirements` in `src/data/posts/index.ts`.
- **Retune:** raising a count lengthens the drill curve for that branch; the
  per-ability Drill costs (`EquipmentDef.teaches[].ap`) set the pace.

## D22 — Articles of War frequency and weighting (T055)

- **Reference:** ✅ the escalation shape (`Law_system_(Tactics_Advance).md`:
  FFTA's law list grows as the story advances); the exact per-day cadence is
  ours.
- **Decision:** campaign day is the clock. Forbidding/commended counts step up
  at days **1 / 8 / 16 / 32**: `1+1` → `2+1` → `2+2` → `3+2`. Articles are drawn
  **weighted, without replacement**, by each Article's authored `weight`
  (0.5–2 in `src/data/articles/`). A commended act pays the Article's `honour`
  (1–3), a legal KO pays 1, Honour caps at 10.
- **Lives in:** `DEFAULT_ARTICLE_FREQUENCY`, `frequencyForDay`,
  `drawDailyArticles` in `src/engine/rules/articles.ts`;
  `HONOUR_LEGAL_KO`, `HONOUR_MAX` in `src/engine/rules/honour.ts` and
  `src/engine/unit.ts`.
- **Retune:** the schedule makes the mid-campaign stricter; weights make a
  particular prohibition common or rare without removing it.

## D23 — Volley multiplier (T061/T150)

- **Reference:** ✅ Honour term (`Combo_(Tactics_Advance).md`:
  `(10 + 4×JP)/10`, at least one JP required); ❌ the firing-line term is
  mentioned ("other characters join in … further increases damage") but never
  quantified.
- **Decision:** `(10 + 4×honour + 2×min(linkers, 4)) / 10`, truncated once.
  Each chaining ally adds 20% to every shot, capped at four allies so a crowd
  cannot dwarf the Honour commitment (+400% at 10 Honour vs +80% at the cap).
  Only the initiator spends Honour; linkers spend nothing. At zero linkers the
  curve is exactly FFTA's.
- **Lives in:** `VOLHONOUR_BASE`, `VOLHONOUR_PER_HONOUR`, `VOLHONOUR_PER_LINKER`,
  `VOLHONOUR_MAX_LINKERS`, `DEFAULT_VOLLEY_LINK_RANGE` in
  `src/engine/actions/volley.ts`.
- **Retune:** the per-linker weight and cap are the coordination knobs; Honour
  cost and cap (`GUARD_SORTIE_COST`, `HONOUR_MAX`) set the economy.

## D24 — Stat growth, levels and Experience (T018/T049)

- **Reference:** ❌ absent — `Stat_growth.md`'s FFTA section is an empty stub;
  the job tables give growth **values and ranks**, not the applied formula.
- **Decision:** `effective[stat] = POST_BASELINE_STATS[stat] +
  floor(growth[stat] × level) + flat mods + kit`, truncating each growth term
  **once**. The level-1 baseline was added by T167 (below): without it a level-2
  soldier had ~16 HP and ~17 ATK, an order of magnitude below the authored
  irregulars. A level-up applies the increment
  `floor(growth × (level+1)) − floor(growth × level)`, so the constant baseline
  cancels and incremental growth telescopes to the same value as a from-scratch
  derivation. Level cap **50**, **100** Experience per level, action XP
  **10 ± 2 per level of difference** clamped **1..99** (all reference values).
- **Lives in:** `POST_BASELINE_STATS` and `deriveStats` in
  `src/engine/stats.ts`; `MAX_LEVEL`,
  `EXPERIENCE_PER_LEVEL`, `ACTION_EXPERIENCE`,
  `EXPERIENCE_PER_LEVEL_DIFFERENCE`, `MIN_EXPERIENCE_AWARD`,
  `MAX_EXPERIENCE_AWARD` in `src/engine/progression/level.ts`.
- **Retune:** growth tables are per-post content; the XP constants set campaign
  pacing, not combat balance.

## D25 — Drill to mastery (T048)

- **Reference:** ✅ shape only (AP masters equipped abilities); the per-item AP
  costs are ours.
- **Decision:** every teachable ability carries its own `ap` cost on the
  equipment that teaches it; Drill earned in battle is applied to every equipped
  item's pending teaches.
- **Lives in:** `EquipmentDef.teaches[].ap` in `src/data/equipment/`;
  `src/engine/progression/drill.ts`.

---

## Baseline measurement (T152)

`tests/unit/balanceBaseline.test.ts` plays the authored **Quick Battle**
(`skirmishSetup()`) through the headless gauntlet on eight fixed seeds, with
both sides on the shipped field AI (`AGGRESSIVE_FIELD_AI`, the policy the
Resolve control uses) and again with a `recruit` company against an `elite`
enemy. Reproduce with:

```bash
npm run test -- --run tests/unit/balanceBaseline.test.ts
```

The **first** run was the "before" picture: every seed finished (115–203 turns)
but the **enemy won 8/8**, losing only 0–3 soldiers. One seed also stalled at
the 512-turn cap on three mutually Shaken soldiers who could each deal exactly
0 damage — that is what produced the Shaken change in D20 above. T153 traced
the lopsided result to the roster's **Speed spread** (40/36/30/32): the fastest
soldier committed alone and was focus-fired. Holding every other stat fixed and
tightening the line to 35/32/34/33 turned the same eight seeds into a 4–4
split; raising HP changed nothing and raising attack made it 8–0, so Speed
cohesion is the lever.

The table below is the **after** picture, and the values the scenarios ship.
T154 then added an `isolation` term to the utility AI (enemies that could reach
the destination next turn beyond the allies that could support it), so the
soldiers no longer feed in one at a time; that moved the same seeds from 4–4 to
**6–2** for the company and lengthened the average fight by roughly eight turns.

| seed        | winner | outcome        | turns | lost (company/enemy) |
| ----------- | ------ | -------------- | ----: | -------------------: |
| baseline-1  | B      | companyDefeat  |   113 |                  4/1 |
| baseline-2  | A      | companyVictory |   109 |                  3/4 |
| baseline-3  | A      | companyVictory |   110 |                  2/4 |
| baseline-4  | A      | companyVictory |   107 |                  2/4 |
| baseline-5  | A      | companyVictory |   113 |                  3/4 |
| baseline-6  | A      | companyVictory |   111 |                  2/4 |
| baseline-7  | A      | companyVictory |   100 |                  1/4 |
| baseline-8  | B      | companyDefeat  |   116 |                  4/3 |

Average length is ~110 turns with ~2.8 casualties a side: a decisive firefight,
not a grind. The company is favoured when both AI sides play the field policy,
which is acceptable for the protagonist's sandbox, but the enemy is a real
threat (it wins two seeds and takes three to four company soldiers). The
recruit-vs-elite run finishes 3–5 for the company, so the difficulty tiers move
the result but do not flip it. The spec asserts only that **both sides win at
least twice** across the fixed seeds — a walkover tripwire, not a target split.

T160 added the missing mission term: for `capture` and `defend` objectives every
AI candidate is scored by how far its march closes on the objective tile (plus a
holding bonus for standing on it, for both sides). The Quick Battle table above
is an **annihilation** board, so it is unchanged by that term — verified by
re-running the spec. It does change `capture`/`defend` actions: the chapter-8
churchyard siege (company holding a walled plateau for six turns) now resolves
on every seed at company levels 5–8 instead of stalling at the turn cap when the
company killed the garrison without standing on the altar.

**Treat this as a baseline, not an equilibrium.** The result is extremely
sensitive to Speed and to AI weights: shifting the same line by a single point
(34/33/35/34) flipped the eight seeds from 4–4 to 1–7, making the marksman
fastest again (36/35/37/36) made it 7–1, and the isolation weight alone takes
the company from 4–4 (0) to 6–2 (1) to 8–0 (2). Speed buys extra turns, and a
cohesive line converts turns into focus fire, so small differences compound.
Expect any future roster or AI change to require a fresh baseline run, not a
local tweak.

## Campaign actions (T165)

`tests/unit/campaignBaseline.test.ts` builds **every** combat contract through
the deployment path with a company at the map's `recommendedLevel` and plays it
once headlessly with the shipped field AI on both sides. Reproduce with:

```bash
npm run test -- --run tests/unit/campaignBaseline.test.ts
```

**Every one of the 24 actions resolves** — no stalls, no turn-cap runs — which
is the structural guarantee the test asserts. The measured outcomes, however,
are a clear to-do list:

| contract                 | map                   | lvl | objective    | win | turns | lost (A/B) |
| ------------------------ | --------------------- | --: | ------------ | --- | ----: | ---------: |
| break-the-bridge         | sainte-colombe-bridge |   1 | capture      | B   |    13 |        4/0 |
| storm-the-farmhouse      | farmhouse-assault     |   3 | capture      | B   |    60 |        4/0 |
| hold-the-redoubt         | redoubt-stand         |   4 | defend       | B   |     3 |        0/0 |
| take-the-mill            | millford-crossing     |   4 | annihilation | B   |    48 |        3/0 |
| clear-the-orchard        | orchard-skirmish      |   2 | rout         | B   |    17 |        3/0 |
| silence-the-battery      | redoubt-stand         |   4 | defend       | B   |     3 |        0/0 |
| clear-the-sunken-lane    | sunken-lane           |   6 | rout         | B   |   138 |        6/2 |
| hold-the-churchyard      | churchyard-stand      |   6 | defend       | A   |    56 |        1/1 |
| take-the-headquarters    | headquarters-raid     |   7 | capture      | B   |   118 |        6/0 |
| carry-the-pass           | highland-pass         |   4 | defend       | B   |     1 |        0/0 |
| crossed-sabres           | crossroads-skirmish   |   2 | survive      | A   |     6 |        1/0 |
| the-rival-foragers       | orchard-skirmish      |   2 | rout         | B   |    17 |        3/0 |
| pistols-at-dawn          | duel-at-dawn          |   2 | annihilation | B   |    12 |        3/0 |
| the-roadside-ambush      | coast-road-ambush     |   3 | rout         | B   |    20 |        3/0 |
| the-deserters-camp       | guerrilla-camp        |   3 | annihilation | B   |    12 |        3/0 |
| the-foragers-quarrel     | orchard-skirmish      |   2 | rout         | B   |    17 |        3/0 |
| pacify-the-coast-road    | coast-road-ambush     |   3 | rout         | B   |    18 |        3/0 |
| clear-the-forest-bands   | blackwood-picket      |   2 | rout         | B   |    20 |        3/0 |
| break-the-guerrilla-camp | guerrilla-camp        |   3 | annihilation | B   |    12 |        3/0 |
| pacify-the-highlands     | highland-pass         |   4 | defend       | B   |     1 |        0/0 |
| clear-the-green-valley   | green-valley-forage   |   3 | capture      | B   |    19 |        3/0 |
| sweep-the-ridge          | ridge-reconnaissance  |   4 | defend       | B   |     7 |        0/0 |
| open-the-crossroads      | crossroads-skirmish   |   2 | survive      | A   |     6 |        1/0 |

Three findings, each tracked as a follow-up:

1. **Defend boards are inverted.** On `redoubt-stand` and `highland-pass` the
   company deploys two or more tiles from the point while the enemy starts as
   close or closer, so an enemy walks onto it and the defeat rule fires in 1–3
   turns without a fight (`carry-the-pass`, `pacify-the-highlands`,
   `hold-the-redoubt`, `silence-the-battery`). A defending company should start
   holding the ground it is defending.
2. **Recommended levels are far below the authored enemy line.** A level-2
   company has roughly 16 HP and 17 ATK; the authored irregulars have 50–70 HP
   and ~30 ATK regardless of level. Actions recommending levels 1–3 are
   therefore not winnable by the field AI at their advertised level, and all
   five chapter battles lose. Either the map levels or the level-1 stat baseline
   needs a pass (D24 gives `floor(growth × level)` with no base).
3. **The finale is out of reach.** `take-the-headquarters` wipes a level-7
   company 6–0 against the command garrison; the AI only wins it at level 8.

None of these is a stall or a broken deployment; they are balance and scenario
orientation work, now measured instead of guessed.

**T166 fixed finding 1.** The company now starts on or beside every defended
tile, and the assault contracts that reused a defend board moved to an assault
one. Re-running the sweep:

| contract              | change                                          |
| --------------------- | ----------------------------------------------- |
| hold-the-redoubt      | **A**, 5 turns, 0/0 (was B in 3 with no fight)  |
| sweep-the-ridge       | **A**, 4 turns, 0/0 (was B in 7)                |
| silence-the-battery   | **A** on `churchyard-stand`, 56 turns           |
| carry-the-pass        | B, 33 turns, 3/0 (was B in 1; now a real fight) |
| pacify-the-highlands  | B, 33 turns, 3/0 (was B in 1; now a real fight) |

Defend boards now run their clock instead of losing on turn one. The remaining
defeats are finding 2 (recommended levels versus the flat enemy stat line) and
finding 3 (the finale), tracked in T167.

## Recommended levels and the level-1 baseline (T167)

T165's second finding: a level-2 post-derived soldier had **~16 HP and ~17 ATK**
against authored irregulars at **50–70 HP and ~30 ATK**, and a Speed of ~4
against their 27–44. The derived and authored stat lines were on different
scales, so the early actions could not be won at their advertised levels. The
company now starts from an authored level-1 line (`POST_BASELINE_STATS`: 30 HP,
10 Élan, 10 ATK, 9 DEF, 5 MAG, 6 RES, **26 SPD**) with the per-level growth on
top, putting both scales on one footing. Movement rates stay out of the baseline
so they keep coming from the post/deployment layer.

Re-running the T165 sweep at each map's recommended level:

| result | count | notes                                                                 |
| ------ | ----: | --------------------------------------------------------------------- |
| A wins |    17 | every defend clock, the finale (`take-the-headquarters`, lvl 7) and 4 of the 6 routs |
| B wins |     7 | `storm-the-farmhouse`, `clear-the-orchard`, `the-rival-foragers`, `the-deserters-camp`, `clear-the-forest-bands`, `break-the-guerrilla-camp` — all level 2–3, the narrowest part of the curve |

The sweep also caught an **unsatisfiable objective**: `orchard-skirmish` and
`coast-road-ambush` asked for `rout 4` from a three-troop garrison, so a company
that killed everything could never finish (a stall once the baseline let it
survive). Both boards now deploy a fourth troop, and a test requires every rout
threshold to be no greater than its garrison.

**T168 re-ran the sweep on two fixed seeds per action**, because a single seed
was a noisy read: several results flipped on the second seed. Two boards lost
both seeds at their hint and were retuned — `orchard-skirmish` to level 3 (all
three orchard actions now win both seeds) and `guerrilla-camp` to level 4 (both
camp actions win both seeds). Every action is a contest or a win now, with only
`pacify-the-coast-road` splitting 1–1 across the seeds:

| contract                 | map                   | lvl | wins (A/B) | turns | lost (A/B) |
| ------------------------ | --------------------- | --: | ---------: | ----: | ---------: |
| break-the-bridge         | sainte-colombe-bridge |   1 |        2/0 |     8 |        0/0 |
| storm-the-farmhouse      | farmhouse-assault     |   3 |        2/0 |    94 |        3/4 |
| hold-the-redoubt         | redoubt-stand         |   4 |        2/0 |     5 |        0/0 |
| take-the-mill            | millford-crossing     |   4 |        2/0 |    27 |        0/3 |
| clear-the-orchard        | orchard-skirmish      |   3 |        2/0 |    41 |        1/4 |
| silence-the-battery      | churchyard-stand      |   6 |        2/0 |    13 |        0/0 |
| clear-the-sunken-lane    | sunken-lane           |   6 |        2/0 |    62 |        0/3 |
| hold-the-churchyard      | churchyard-stand      |   6 |        2/0 |    13 |        0/0 |
| take-the-headquarters    | headquarters-raid     |   7 |        2/0 |   111 |        0/3 |
| carry-the-pass           | highland-pass         |   4 |        2/0 |    16 |        0/3 |
| crossed-sabres           | crossroads-skirmish   |   2 |        2/0 |     6 |        0/0 |
| the-rival-foragers       | orchard-skirmish      |   3 |        2/0 |    34 |        1/4 |
| pistols-at-dawn          | duel-at-dawn          |   2 |        2/0 |    34 |        1/3 |
| the-roadside-ambush      | coast-road-ambush     |   3 |        2/0 |    46 |        2/4 |
| the-deserters-camp       | guerrilla-camp        |   4 |        2/0 |    43 |        1/4 |
| the-foragers-quarrel     | orchard-skirmish      |   3 |        2/0 |    44 |        1/4 |
| pacify-the-coast-road    | coast-road-ambush     |   3 |        1/1 |    41 |        2/3 |
| clear-the-forest-bands   | blackwood-picket      |   2 |        2/0 |    39 |        1/3 |
| break-the-guerrilla-camp | guerrilla-camp        |   4 |        2/0 |    43 |        1/4 |
| pacify-the-highlands     | highland-pass         |   4 |        2/0 |    13 |        0/3 |
| clear-the-green-valley   | green-valley-forage   |   3 |        2/0 |    40 |        0/3 |
| sweep-the-ridge          | ridge-reconnaissance  |   4 |        2/0 |     4 |        0/0 |
| open-the-crossroads      | crossroads-skirmish   |   2 |        2/0 |     6 |        0/0 |

The company is the favourite across the board, which is acceptable for the
protagonist's campaign and much healthier than the 3–21 "before". Reproduce the
table with the sweep command above.

## D26 — Condition-driven Orders Tempo (T176)

Conditions already authored `statMods.spd`: **Double-Quick** is `+20` and
**Bogged** is `-20`. Orders Tempo therefore reads one number,
`effectiveSpeed(unit) = floor(spd × (100 + mods.spd) / 100)`, clamped at zero,
rather than the reference's ×2 / ÷2 shortcut. The authored percentage is data
(`src/data/conditions.ts`), so a rebalance is a content edit; `tempoSpeed`'s
×2 / ÷2 helper stays as the reference-shaped alternative for a future condition
that wants it, and the two never combine.

The same task made the control conditions bite: `blocksMove` (Pinned) refuses a
march, `blocksAbilities` (Lamed) refuses action abilities, `blocksAct` (Stunned)
refuses every order. Each is a new entry in the closed `BattleRejectionReason`
set, so the Field can say why an order was refused instead of silently
ignoring it.

## D27 — Where a soldier's Reprimands live (T174)

Escalation needs a per-soldier record that survives a save, so it lives in
`BattleState.rules.reprimands` as `{ unitId, reprimands }` pairs — not derived
from the event log, which a mid-battle save would lose. The list is kept in
deployment order with zero-count entries dropped, so the value stays canonical
for `hashBattleState`.

One resolved action is judged **once**, and only after it lands: a charged
action whose caster falls or whose target walks off is never punished for
something that did not happen.

## D28 — Honour pacing in the live loop (T175)

The live loop uses the D22 economy unchanged: one Honour per lawful knockout,
a commended Article's authored `honour` (1–3), one award per action (the larger
of the two), cap ten, nothing earned on lawless ground. Two consequences worth
recording:

- a soldier needs **ten lawful knockouts or commendations** in one action to
  call a Guard Sortie without outside help;
- the **Quick Battle** therefore opens with three Honour per company soldier.
  It is a sandbox scene with no earlier turns to earn Honour in, and three is
  enough to open a Volley while staying short of the ten a formation costs —
  which is the contrast the scene exists to show. The campaign earns it.

## D29 — What is still rules-only after Phase 29

The phase wired the Articles, the Provost, Honour from play, Volleys, Guard
Sorties, the speed/control conditions and the lawless aftermath. Six designed
systems remain module-only, and `docs/HOW_TO_PLAY.md` §12 lists them:
Order cards / General Orders (no live order), Commissions (nothing awards one),
the Provost's casualty clearing (never called), per-action XP/Drill (the
campaign still pays contract rewards), the elevation range bonus (no authored
order opts in), and the field AI's use of Volleys and Guard Sorties.

## T181 — the AI spends the Honour (measured)

The field AI now enumerates a Volley (committing its whole pool) and a Guard
Sortie (when the story has unlocked one and the pool holds ten). Measured on the
T152 Quick Battle sweep, 8 seeds, before the scene was retuned:

| Opening Honour        | Company / enemy wins |
| --------------------- | -------------------- |
| 3 each                | 0 / 8                |
| 1 each                | 2 / 6                |
| 3 company, 0 enemy    | 8 / 0                |
| **2 company, 1 enemy** | **5 / 3** and 4 / 4 |

Three Honour was a one-shot kill on both sides — `(10 + 4×3 + 2)/10` is ×2.4
power on every shot of the firing line — so whichever line fired first won every
seed. One each handed the defence the edge; three-versus-none made the company's
first volley a free kill. Two against one restores the T152 contest: the
protagonist is marginally favoured and the volley is a decision, not a decider.
The Quick Battle scene's `SKIRMISH_STARTING_HONOUR` / `SKIRMISH_ENEMY_HONOUR`
carry the values; the AI's assumed linker count
(`DEFAULT_LINKERS_FOR_SCORING = 1`) is the other authored number.

Two side effects worth recording: the AI now reads the battle's **own** posting
(`state.rules.orders`) and Commissions by default, so it avoids breaches in an
AI-driven battle without the caller re-supplying the day's Articles; and the
whole-field valuation of a formation sums a per-foe forecast, so a Guard Sortie
is scored on the damage it does across the line.

## D30 — Two "gaps" that are decisions

Phase 29 listed two systems as unwired that are not waiting on work, and Phase
30 retires them rather than leaving them to rot on a to-do list.

**The Provost clearing casualties.** `moveCasualty` moves a body off a tile, but
T146 already gives out-of-action soldiers no grip on the ground: pathfinding and
the move validator ignore them, so a corpse can never seal a chokepoint. The
helper stays as a scenario tool (and a natural hook if the rules ever make the
fallen block a tile), but no battle calls it and none needs to.

**Experience and Drill from individual actions.** The per-action formulas exist
and are tested, but the campaign pays the contract's authored reward. That is
deliberate: a contract is the unit of progression, so one action's payout is a
single legible number the Mess can show before you take it, rather than a
running tally the player has to reconstruct. Revisit only if playtests say the
contract reward is too coarse a lever.

## D31 — A Commission costs one Regimental Honour (T183)

FFTA's hero medal is a story gift; the retheme makes it a company purchase
instead, because the mapping already makes **Regimental Honours** the clan-title
analogue (mapping §1) and the campaign has no named heroes to gift one to.

The terms: one Honour per medal, one medal per soldier, blocked when the war
chest is empty or the soldier already holds one, and the medal is struck with
the bearer if they leave the roster. The value is `COMMISSION_HONOUR_COST = 1`
on the company — a distinction buys one soldier's immunity from the Red Card for
the rest of the campaign, which is a meaningful trade against the contract
rewards that grant Honours in ones and twos.

## D32 — Order cards are an order, and the hand is the whole pool (T184)

A card now changes the posting a battle is judged against, so an action can be
fought under a law the company itself imposed. Two authoring choices:

- **The hand is the whole authored pool**, not a per-company selection. A card
  is staff work rather than kit, and `canPlayOrderCard` already refuses a card a
  posting cannot use (`already-active`, `not-active`, `at-capacity`,
  `lawless`), so the Field can grey out the dead ones without the engine needing
  a "which cards does this company own" record. Revisit if cards should cost
  Crowns or slots.
- **Three cards.** One Standing Order (a company-imposed restraint on
  incendiaries) and two Counter-Orders (strike the rifle and sabre orders). A
  card costs a whole turn, so a small hand is a real decision; the wider FFTA
  Anti-Law ranks are left as future variants.

## D33 — A General Order is free, and one use per battle (T190)

FFTA's Advanced Law is a card the Judgemaster plays; the retheme makes it the
**company's** privilege, so it costs the company nothing but the privilege
itself. Two authored numbers, both in `src/data/generalOrders.ts`:

- **One waiver per battle** (`DEFAULT_GENERAL_ORDER_USES`). A free order that
  could strike every Article would make the posting meaningless; one waiver is
  enough to answer a posting that has closed off the company's best plan, which
  is exactly the tactical situation the mechanic exists for.
- **Two privileges** (`Royal Warrant`, `Colonel's Discretion`), both one use.
  They are the same mechanic with different fiction: a second *name* rather than
  a second use, so the band reads as a company's staff work. Content can author
  a privilege with more uses without touching the engine.

It is the engine's first genuinely **free** order: `commandEndsTurn` is false for
it, so the soldier keeps both slots, and `applyCommand` records no spent march —
the `hasMovedThisTurn`/`hasActedThisTurn` pair from T127 is what makes that
expressible without a special case in the turn pipeline.

Measured effect on the T152 Quick Battle sweep: none. The field AI does not
invoke privileges (they are the player's call), so the 8-seed table is unchanged
at 5–3 and 4–4.

## What Phase 30 leaves open

Nothing that the guide used to apologise for: the Articles, the Provost, Honour,
Volleys, Guard Sorties, Commissions, the pre-battle hand, the card band, the camp
roll built from the real company, speed and control conditions, the lawless
aftermath, the AI's use of the Honour orders and the elevation range bonus all
run. **General Orders** (the privilege that waives an Article without spending a
turn) remain rules-and-tests only — the order cards are the live way to change a
posting — and the campaign's own mid-battle reward bookkeeping (per-action XP)
stays a decision (D30).

## D34 — One game: the campaign is the product (T193/T194)

The build had grown a **collection of systems in tabs** — a demo Field, a Quick
Battle, a campaign, and four camp screens duplicated both in the top navigation
and inside the camp suite. That is a development harness; a player meeting it
cannot tell what the game is.

The consolidation:

- **The campaign is the game.** The build boots into it, and with no contract
  taken the Field shows a **briefing** (company, day, war chest, the day's
  posting, the Mess as the next step) rather than a commandable board with
  nothing behind it. The bottom dock steps aside so no order can be issued into
  an empty campaign.
- **Four places, not ten.** Field · Camp · Field Manual · Settings. Every camp
  screen lives in the camp's sidebar, which gains **Saves** and **Scenarios**.
- **Nothing was deleted.** The sandbox scenes are honest development tools, so
  they moved behind the camp's Scenarios screen (Quick Battle, Sandbox Field,
  Drill Square, Lobby) and the guide describes them as such. The campaign's demo
  company stayed and became a genuine roster: its sergeant now carries an
  attached post and trained kit, so the barracks, the Drill ledger and the Field
  describe the same soldier.

One knock-on worth recording: the e2e suite had been reaching camp screens
through the top tabs, so the consolidation rewrote the navigation half of it
(`openCamp`, `openScenario`, `openSandbox` helpers) and every battlefield spec
now opens the sandbox explicitly. That is the right shape — a spec should travel
the way a player does.

## D35 — The camp is the company: write-through (T196–T198)

Phase 32 collapsed the navigation, but the camp suite was still a **preview**: the
barracks held the roster in component state, the Quartermaster traded against the
authored demo company, and the Campaign Map placed markers on a prototype. So the
camp looked like the game and did not change it — the worst of both, because a
player's edits appeared to work and were silently discarded.

Every camp screen now reads **and writes** the live `CampaignSave`:

| Screen | Writes |
| ------ | ------ |
| Barracks (post, kit) | `company.roster` — through `withRosterMember`, which re-validates via the authored factories |
| Commissions | `company.commissions` and `company.honours` |
| Quartermaster | `company.crowns` and `inventory`, through the engine's `buyKit`/`sellKit` |
| Campaign Map | `map` plus `company.theatre` and the calendar, through `placeMarker`/`travelCompany`/`huntTreasure` |

Each write goes through the engine's own mutation helper rather than editing the
save by hand, so the camp cannot invent an invalid company. The screens keep
local state only when **no** campaign is attached, which is the read-only preview
the unit tests and the scenarios use.

One deployment bug fell out of the audit: `buildBattleFromContract` spread the
stored unit and only overrode its **stats**, so a soldier deployed under their
old snapshot `postId` — the old post's name and Article facts with the new post's
numbers. The deployment now takes the post from the assignment, which is the same
source the barracks shows.

## D36 — One war, saved (T200–T202)

Three persistence rules, each fixing a way the build could lose or corrupt a war:

1. **The autosave is the game.** The shell resumes `AUTOSAVE_SLOT` on load and only
   falls back to the authored opening when the slot is missing or unreadable. The
   autosave effect is gated on the resume having been *attempted*, so a page load
   can never overwrite the war it was about to restore.
2. **A save is a save.** The campaign payload deliberately does **not** carry a
   `BattleState`; the only durable record of an action in flight is the contract
   ledger. `resumeCampaign` therefore redeploys the accepted contract's battle from
   the save's own seed, day and map — `battleSeedFor` makes that byte-identical to
   the battle that was interrupted (pinned by a state-hash test).
3. **A restore replaces the whole war.** `restoreCampaign` returns a complete
   `CampaignState`, and the shell resets the Field and its renderer, because a
   restore that only swapped the ledger left the previous campaign's battle on the
   board — and the next order went into it.

Starting a new campaign is an **explicit, confirmed** action rather than a page
load: it replaces the working company and its autosave (filed slots survive), and
it is offered from the briefing once the story has concluded.

## D37 — A contract is fought where it is posted (T204)

The theatre is a **constraint**, not decoration: `contractAcceptanceBlockers`
refuses a contract whose authored `regionId` is not the company's
(`wrong-region`), so the campaign map decides what the Mess can offer. The rule
lives in the reducer — the single place a contract is accepted — rather than in
the Mess, so the Field can never be handed a battle the company did not march to.

Three supporting choices:

- **A contract with no region is posted from anywhere.** Some postings are staff
  work rather than ground, and refusing them would be a rule the fiction does not
  support.
- **A company on the road is in no region**, so every regional contract is out of
  reach until it arrives.
- **The board offers the march.** Discovering that work is elsewhere should not
  require leaving the board, finding a region on the grid and coming back, so the
  Mess carries its own *March there* — the same `marchToRegion` the map uses,
  travel days included.

The demonstration campaign must therefore be able to **reach** every region it
posts work in: `travelPlan` throws for a region that is not on the map, so an
unmapped posting is a dead card. That is now the T215 rule (D40) rather than a
fixed list of four markers.

## D38 — The level curve (T208)

The campaign used to open with a **level-30** company. That number was honest when
it was written (T152: a level-4 company was outrun by the regulars' Speed and lost
every seed), but it meant the campaign had no curve at all — the level, the
recruiting office and the barracks were things a player read rather than earned.

The company is now **raised at level 2** with three soldiers and a musket nobody
has mastered, and the authored rewards carry it forward. The measured curve, by
the chapter that posts each contract (FFTA's 100 Experience per level):

| Chapter | Postings | XP | Cumulative XP | Company level |
| ------- | -------- | -- | ------------- | ------------- |
| 1 | 4 | 120 | 120 | 3 |
| 2 | 7 | 196 | 316 | 5 |
| 3 | 6 | 230 | 546 | 7 |
| 4 | 5 | 205 | 751 | 9 |
| 5 | 4 | 215 | 966 | 11 |
| 6 | 2 | 90 | 1056 | 12 |
| 7 | 1 | 60 | 1116 | 13 |
| 8 | 1 | 80 | 1196 | 13 |
| 9 | 1 | 100 | 1296 | **14** |

`CAMPAIGN_TARGET_LEVEL` records the arrival (14) so a rebalance has one place to
change it. The shape is the point: early chapters pay for **breadth** (many
postings, small rewards) and the late ones for **depth** (one contract, a big
payout), so the company levels roughly twice a chapter at first and once a beat
afterwards. FFTA's cap of 50 is not reachable without multiplying every reward by
four, which would make one contract a two-level jump — recorded here as a
deliberate ceiling rather than an oversight.

Two consequences followed from starting weak: the opening roster dropped from five
soldiers to **three** (the other two became authored reserves for the recruiting
office), and the demonstration campaign's own hardware was retuned down to what a
raised detachment would carry — Charleville muskets and a Land Pattern, not Baker
rifles.

## D39 — Chapter-gated postings (T209)

Every contract carries a `chapter` now, so the board grows with the story instead
of posting the whole war on day one:

- a **story** contract's chapter is the spine's — the beat that opens it;
- a **side** posting's chapter is an **availability gate**, which is why the spine
  does not list it. The content checks distinguish the two, and each explains
  itself in the Mess (*"Not yet posted: the story opens this at chapter N"*).

## D40 — The theatre charts every region it posts work in (T215)

`D37` makes a contract's `regionId` a hard constraint. That turned a **content**
table into a correctness question: a posting is only reachable if the Campaign
Map holds a marker for its region, and the map only holds what it was given.

It was given four. `src/ui/CampaignMap.tsx` hand-authored five markers
(Sainte-Colombe, the Blackwood, the Crossroads, the Coast Road, the Highlands) and
the demonstration campaign copied four of them, while the contract board posts work
in **seven** regions. *Sweep the Ridge* (`the-ridge`) and *Clear the Green Valley*
(`the-green-valley`) were therefore listed with a **March there** button that
called `travelCompany` on a region that was not on the map — a throw, and a
posting with no way to reach it. Nothing caught it because no test compared the
two tables.

Two decisions fix it, and neither is a number:

- **Derive the marker table from the locations.** `src/data/maps/markers.ts`
  projects one marker per region from the authored locations
  (`regionLocation`/`theatreRegions`), keeping each region's name and terrain and
  its authored treasure rules as `data` (`nearTerrain` adjacency intact — mapping
  §10). The campaign controller and the Campaign Map screen both brand that one
  table, so "which regions exist" has a single answer.
- **Chart on the march, don't pre-chart the war.** The map must still *grow*
  (`T073`: FFTA awards area tokens one at a time), so the campaign opens with only
  the ground the **chapter-1 board** names and `chartRegion` places a region's
  marker into the first free slot when the company marches to it. A region the
  locations do **not** author is left uncharted, so `travelPlan` still fails loudly
  — "not charted yet" and "not in the theatre" stay different answers.

`tests/unit/markers.test.ts` pins the invariant against the **whole** authored
contract list (every posted region is charted, every charted region is authored,
every spoils item is authored equipment), so a contract in a new region without a
location fails the suite instead of stranding the player.

## D41 — One derivation for a soldier's stat line (T221)

`deriveStats` (T018) composes a soldier from three layers: the level-1 baseline,
post growth and flat modifiers. Two of those layers are **not** in the growth
table — the kit's stat mods and the movement rates — so someone has to add them,
and that "someone" had drifted into three places that disagreed:

| Caller | Post growth | Kit | Movement |
| --- | --- | --- | --- |
| Barracks (company detail) | yes | **yes** | no |
| Barracks (post preview) | yes | no | no |
| Deployment (`battleSetup`) | yes | **no** | yes (fallback) |
| Demo roster (`createDemoCompany`) | yes | no | no |

The visible results: the camp read **46/46 HP** for a soldier who fights with 56,
the post screen showed **Move 0 / Climb 0** for a soldier who walks four tiles,
and a musket and uniform that read `+8 Steel, +10 HP` in the barracks were
discarded the moment the soldier took the field.

`deriveMemberStats` (and its preview sibling `deriveAssignmentStats`) is now the
single derivation, and the camp, the barracks preview, the post change, roster
recovery and deployment all call it. The movement baselines it fills in are
`DEFAULT_MOVE_RATE = 4` and `DEFAULT_JUMP_RATE = 2` (FFTA lists Move/Jump as fixed
rates, not growth, so they are authored defaults rather than per-post columns).

Two invariants follow, and `tests/unit/battleSetup.test.ts` pins both:

- the block **stored** on a roster soldier equals what deployment derives, so
  `unit.hp <= unit.stats.hp` stays true and a recovered casualty is whole;
- a kit or post change **re-derives** the stored block (`updateRosterMember`),
  so the camp cannot drift from the field between battles.

## D42 — A clocked board is a contest (T216)

A `survive` or `defend` board is won by the company outlasting the clock (or
holding the point), so the **enemy** is the side that owes the attack. The
utility AI had no notion of the board's objective: it scored damage and
position, and whenever closing meant eating return fire (`exposure`) it held
its deployment tiles instead, so the boards resolved without a fight —
`crossed-sabres`, `sweep-the-ridge` and the churchyard siege all read `0/0` in
the campaign table, despite `AGGRESSIVE_FIELD_AI` already preferring a march.

Two role helpers now sit beside `objectiveTileOf` in `src/ai/utility.ts`:

- `owesTheAttack(state, actor)` — `true` for the **enemy** on a `survive` or
  `defend` board. A pressing candidate drops the `exposure` penalty, pays an
  extra `press` weight per tile of distance from the nearest hostile (default
  **6**, field AI **12**) and never receives the `brace` bonus.
- `holdsTheGround(state, actor)` — `true` for the **company** on a `defend`
  board. A company candidate that ends the turn on the defended tile pays a
  `garrison` weight (**800**, deliberately larger than a single attack): the
  action is lost the instant an enemy stands on the point, and before this the
  company AI chased a shot off the tile and handed the enemy a bloodless
  victory.

The second half is the clock. `settleObjective` advances once per **completed
Orders Tempo turn** — one soldier activation, not one round — so on a 7–13
actor board the old counts (4–6) expired inside a single round, before any
fighting could happen. Each survive/defend board was re-authored in those
units, and where the defence was measurably one-sided its recommended level:

| board | objective | was | now |
| --- | --- | --- | --- |
| `crossroads-skirmish` | survive | 6 turns | 18 turns |
| `pay-chest-escort` | survive | 6 turns | 18 turns |
| `redoubt-stand` | defend | 5 turns, lvl 4 | 30 turns, lvl 4 |
| `ridge-reconnaissance` | defend | 4 turns, lvl 4 | 24 turns, lvl 3 |
| `churchyard-stand` | defend | 6 turns, lvl 6 | 40 turns, lvl 4 |

The measured campaign table (two fixed seeds, field AI both sides), after the
change. Every survive/defend posting is now a fight with losses on both sides,
and `tests/unit/campaignBaseline.test.ts` asserts that:

| contract                 | map                   | lvl | obj          | wins (A/B) | turns | lost (A/B) |
| ------------------------ | --------------------- | --: | ------------ | ---------: | ----: | ---------: |
| break-the-bridge         | sainte-colombe-bridge |   1 | capture      |        2/0 |     8 |        0/0 |
| storm-the-farmhouse      | farmhouse-assault     |   3 | capture      |        2/0 |   100 |        3/4 |
| hold-the-redoubt         | redoubt-stand         |   4 | defend       |        2/0 |    30 |        1/2 |
| take-the-mill            | millford-crossing     |   4 | annihilation |        2/0 |    44 |        1/4 |
| clear-the-orchard        | orchard-skirmish      |   3 | rout         |        2/0 |    41 |        0/4 |
| silence-the-battery      | churchyard-stand      |   4 | defend       |        2/0 |    54 |        1/1 |
| clear-the-sunken-lane    | sunken-lane           |   6 | rout         |        2/0 |    63 |        0/3 |
| hold-the-churchyard      | churchyard-stand      |   4 | defend       |        2/0 |    51 |        1/2 |
| take-the-headquarters    | headquarters-raid     |   7 | capture      |        2/0 |   138 |        0/4 |
| carry-the-pass           | highland-pass         |   4 | rout         |        2/0 |    16 |        0/3 |
| crossed-sabres           | crossroads-skirmish   |   2 | survive      |        2/0 |    18 |        1/1 |
| the-rival-foragers       | orchard-skirmish      |   3 | rout         |        2/0 |    39 |        1/4 |
| pistols-at-dawn          | duel-at-dawn          |   2 | annihilation |        2/0 |    31 |        1/3 |
| the-roadside-ambush      | coast-road-ambush     |   3 | rout         |        1/1 |    41 |        2/3 |
| the-deserters-camp       | guerrilla-camp        |   4 | annihilation |        2/0 |    49 |        1/4 |
| sabres-at-the-ford       | millford-crossing     |   4 | annihilation |        2/0 |    47 |        1/4 |
| the-foragers-quarrel     | orchard-skirmish      |   3 | rout         |        2/0 |    47 |        1/4 |
| pacify-the-coast-road    | coast-road-ambush     |   3 | rout         |        1/1 |    38 |        2/3 |
| clear-the-forest-bands   | blackwood-picket      |   2 | rout         |        2/0 |    37 |        0/3 |
| break-the-guerrilla-camp | guerrilla-camp        |   4 | annihilation |        2/0 |    58 |        1/4 |
| pacify-the-highlands     | highland-pass         |   4 | rout         |        2/0 |    13 |        0/3 |
| clear-the-green-valley   | green-valley-forage   |   3 | capture      |        2/0 |    38 |        0/3 |
| sweep-the-ridge          | ridge-reconnaissance  |   3 | defend       |        2/0 |    24 |        1/1 |
| open-the-crossroads      | crossroads-skirmish   |   2 | survive      |        2/0 |    18 |        1/1 |

Played with the **opening** company (level 2, three soldiers) over eight seeds,
`crossed-sabres` and `open-the-crossroads` now run the full 18 turns: the
company wins all sixteen runs, losing 0–1 soldiers to enemy fire while breaking
the rival company (3 losses on every seed) — a contest instead of a walkover.

## D43 — The chapter-2 mill is held by a rearguard with a gun (T217)

The T217 note measured the **opening** company (level 2, three soldiers) on
`take-the-mill` over eight seeds and saw it lose every run without killing a
soul. That reading is no longer true, and two things explain it:

- **D41 (`T221`) gave the opening company its kit.** Before that the demo
  roster stored (and the field deployed) post growth without the musket's
  `+8 Steel` or the uniform's `+10 HP`, so the level-2 company fought with
  `atk 27 / hp 46` instead of `atk 37 / hp 56`. With the kit it splits the old
  three-troop garrison **4–4** at level 2 and wins **8–8** at level 3.
- **The posting is gated past level 2 anyway.** `take-the-mill` requires an
  **Engineer** post and **4 units** (chapter 2); D38 puts the company at level
  **4–5** by the end of chapter 2. At those levels the old garrison was a
  walkover: the opening company at level 4 won 8–8 with **zero** losses in
  14–26 turns, and so did the campaign-baseline company (2/0 in 26 turns, 0/3).

The board was retuned to its advertised level rather than re-priced down: the
`millford-crossing` enemy zone gains a fourth tile at `{9, 4}` and the order of
battle adds the rearguard's **six-pounder section** (level 3) behind the line.
The map is shared with `sabres-at-the-ford` (chapter-3 skirmish), which fields
the same garrison and remains winnable at its recommended level 4.

Measured after (eight seeds, field AI on both sides):

| company | wins | company losses | enemy losses | turns |
| --- | ---: | ---: | ---: | ---: |
| opening, level 2 (not a legal posting: needs Engineer + 4 units) | 3/8 | 1–3 | 0–4 | 65–91 |
| opening, level 3 | 8/8 | 1–2 | 4 | 67–106 |
| opening, level 4 (recommended) | 8/8 | 0–2 | 4 | 48–112 |
| opening, level 5 (D38 chapter-2 arrival) | 8/8 | 0 | 4 | 22–33 |
| campaign-baseline fixture, level 4 | 8/8 | 0–1 | 4 | 37–59 |

The campaign table records the recommended-level split as **2/0, 44 turns,
1/4** (company/enemy losses), and `sabres-at-the-ford` as **2/0, 47 turns,
1/4**. The action is a winnable contest at the level D38 says the company will
have reached by chapter 2, so the Mess keeps posting it as ordinary work at its
recommended level 4.

## D44 — The coast road is a level-4 posting (T227)

T168 left `pacify-the-coast-road` as the sweep's one 1–1 split and flagged it for
a re-check. `the-roadside-ambush` shares the same `coast-road-ambush` board and
order of battle (line deserter, blackwood guerrilla, pass sniper, town levy;
`rout 4`), so both postings were measured over eight seeds with the
campaign-baseline company:

| company level | wins | note |
| --- | ---: | --- |
| 2 | 0/8 | wiped on every seed |
| 3 (was recommended) | 1/8 | the sweep's 1–1 was two lucky fixed seeds |
| 4 (now recommended) | 8/8 | 0–1 soldiers lost, 4 raiders broken |

The raiders' pass sniper and guerrilla outfight a level-3 line, so level 3 was
one below the contest — the rule T167 set ("`recommendedLevel` reflects the
level at which that action is a contest"). The board now recommends **level
4**; the campaign sweep reads **2/0, 41 turns, 0/4** for `the-roadside-ambush`
and **2/0, 37 turns, 0/4** for `pacify-the-coast-road` at the two fixed seeds.

## D45 — More work for the late war (T228)

Chapters 6–9 fielded two, one, one and one contract between them, so the last
third of the campaign had almost nothing to do but the story spine. A board, two
troops and three postings join the board:

- **`crossroads-barricade`** — a 12×8 village street board in the Crossroads
  (`annihilation`, recommended level 6), with five company deployment tiles and
  six for the garrison.
- **`deserter-grenadiers`** (militia, level 5) and **`hedgerow-pickets`**
  (guerrilla, level 5) — two late-war irregulars who hold it.
- **Storm the Barricade** — a chapter-6 battle on the new board (fee 300;
  requires a Grenadier post and five soldiers; pays 1650 Crowns / 85 Drill /
  60 XP / 2 Honours / a grenadier broadsword).
- **Pickets at the Pass** — a chapter-5 skirmish on the Highland Pass (fee 140;
  it joins the two highland postings; pays 820 Crowns / 45 Drill / 35 XP /
  1 Honour / a slouch hat).
- **Salvage the Wagons** — a chapter-7 four-day detachment in the Crossroads
  (fee 110; requires an Engineer and three soldiers).

Measured in the campaign sweep (two fixed seeds, field AI on both sides):
`storm-the-barricade` resolves **2/0** in 89 turns with 0/5 losses and
`pickets-at-the-pass` **2/0** in 13 turns with 0/3 losses. Over eight seeds the
barricade is won 8/8 at level 4 (1–2 soldiers lost), level 5 (0–2) and level 6
(0), and the pass 8/8 at every level from 4 to 6. The campaign now fields **34
contracts** (26 combat, 8 detachments) across 18 boards and 26 troops.

## D46 — Every soldier uses their own orders (T229)

The battle's `abilities` catalogue is the **union** of everything on the field:
the deployed company's chosen skillsets (plus learned actions) and the
irregulars' authored kits. Nothing used to check which soldier an entry belonged
to — `validateCommand`, the Orders band and the AI all read the union — so a
fusilier could order `pillage` (the forager's), an enemy could fire the
company's own orders, and the Orders band showed every kit in the battle. The
guide already described the intended rule ("a soldier's orders are their post's
kit plus what they learn from kit").

`Unit` now carries an optional `actionIds` loadout, stamped on the **deployed
battle copy**: `deployCompany` derives it from the chosen `actionSkillsetId`'s
actions plus learned action-class abilities, `deployEnemies` from the troop's
authored actions, the Provost gets none, and the Quick Battle's preset fighters
their listed actions. `validateCommand` refuses any other `act` with
`ability-not-known`, `actionOptionsFor` filters the Orders band, and
`chooseTurn`, `exposureAt` and the naive AI respect the same list. Authored
fixtures that omit `actionIds` (the demo sandbox, unit tests) keep the
whole-catalogue behaviour.

Two consequences surfaced from the measurements and are fixed with it:

- **A basic attack floor.** Several authored kits had no affordable attack at
  all — scout hounds' only attack costs 7 with a 4-Élan pool, and some
  commanders, signallers and levies carry nothing but support — because the old
  shared catalogue had been supplying their damage. Every soldier now also
  carries the universal **basic attack** (`BASIC_ATTACK_ABILITY_ID =
  "bayonet-charge"`, 0 Élan): FFTA's free Attack command, so no kit or troop is
  ever toothless.
- **The stale balance.** The earlier tables were measured while everyone shared
  every action. Re-measured with the rule and the basic attack, three postings
  needed retuning: `redoubt-stand` defend clock 30 → 40 turns (the company now
  takes a loss: 1/4), `blackwood-picket` recommended level 2 → 3 (level 2 lost
  both seeds) and `guerrilla-camp` 4 → 5 (level 4 split 1–1). The Quick Battle
  roster was brought back to a contest by giving its company fighters their
  campaign post kits (Bouvet `grenade-lob`/`storm-the-breach`, Aubry
  `close-order-drill`, Okafor `mark-the-range`, Marchand the surgeon kit plus
  `snap-shot`): **4–4** across the eight seeds (0–8 after the rule, before the
  retune).

The campaign table after T229 (two fixed seeds, field AI both sides) — every
posting resolves, and the six clocked boards still show both-side casualties:

| contract                 | map                   | lvl | obj          | wins (A/B) | turns | lost (A/B) |
| ------------------------ | --------------------- | --: | ------------ | ---------: | ----: | ---------: |
| break-the-bridge         | sainte-colombe-bridge |   1 | capture      |        2/0 |     8 |        0/0 |
| storm-the-farmhouse      | farmhouse-assault     |   3 | capture      |        2/0 |    76 |        2/4 |
| hold-the-redoubt         | redoubt-stand         |   4 | defend       |        2/0 |    42 |        1/4 |
| take-the-mill            | millford-crossing     |   4 | annihilation |        2/0 |    54 |        1/4 |
| clear-the-orchard        | orchard-skirmish      |   3 | rout         |        2/0 |    44 |        1/4 |
| silence-the-battery      | churchyard-stand      |   4 | defend       |        2/0 |    48 |        1/2 |
| clear-the-sunken-lane    | sunken-lane           |   6 | rout         |        2/0 |    33 |        0/3 |
| hold-the-churchyard      | churchyard-stand      |   4 | defend       |        2/0 |    53 |        1/2 |
| take-the-headquarters    | headquarters-raid     |   7 | capture      |        2/0 |   161 |        1/5 |
| carry-the-pass           | highland-pass         |   4 | rout         |        2/0 |    19 |        1/3 |
| storm-the-barricade      | crossroads-barricade  |   6 | annihilation |        2/0 |    63 |        0/5 |
| crossed-sabres           | crossroads-skirmish   |   2 | survive      |        2/0 |    18 |        2/1 |
| the-rival-foragers       | orchard-skirmish      |   3 | rout         |        2/0 |    48 |        1/4 |
| pistols-at-dawn          | duel-at-dawn          |   2 | annihilation |        2/0 |    30 |        1/3 |
| the-roadside-ambush      | coast-road-ambush     |   4 | rout         |        2/0 |    32 |        1/4 |
| the-deserters-camp       | guerrilla-camp        |   5 | annihilation |        2/0 |    28 |        0/4 |
| sabres-at-the-ford       | millford-crossing     |   4 | annihilation |        2/0 |    46 |        0/4 |
| the-foragers-quarrel     | orchard-skirmish      |   3 | rout         |        2/0 |    47 |        1/4 |
| pickets-at-the-pass      | highland-pass         |   4 | rout         |        2/0 |    15 |        0/3 |
| pacify-the-coast-road    | coast-road-ambush     |   4 | rout         |        2/0 |    31 |        1/4 |
| clear-the-forest-bands   | blackwood-picket      |   3 | rout         |        2/0 |    54 |        1/3 |
| break-the-guerrilla-camp | guerrilla-camp        |   5 | annihilation |        2/0 |    27 |        0/4 |
| pacify-the-highlands     | highland-pass         |   4 | rout         |        2/0 |    15 |        0/3 |
| clear-the-green-valley   | green-valley-forage   |   3 | capture      |        2/0 |    36 |        0/3 |
| sweep-the-ridge          | ridge-reconnaissance  |   3 | defend       |        2/0 |    24 |        1/1 |
| open-the-crossroads      | crossroads-skirmish   |   2 | survive      |        2/0 |    18 |        1/1 |

## Still open

- **Tune the baseline.** The D16–D24 values are a defensible starting point,
  not a verdict; run the headless gauntlet (T130) and playtests, then record any
  change here. Every measured defect from the Phase-38 sweep is closed: the
  clocked boards are contests (**D42**), `take-the-mill` is retuned to its
  recommended level (**D43**), the coast road's hint is raised to the level
  it is fought at (**D44**) and the wave of retunes from per-soldier action
  loadouts is recorded in **D46**.
- **FFTA's own MP regeneration is still undocumented.** `MP_(stat).md`'s FFTA
  section remains a stub, so D20 is ours; revisit if the reference expands.
- **Content breadth.** Formula decisions do not fix the thin campaign data
  (contracts, maps, enemies). T228 added a late-war board, two troops and three
  postings; chapters 8–9 remain the spine's single beats by design.
- **Campaign action balance.** T165's table is the "before"; T166 fixed the
  defend orientation, T167 the stat scale, T168 the two misleading hints and
  T227 the last 1–1 split. Re-run the sweep whenever a garrison changes.

