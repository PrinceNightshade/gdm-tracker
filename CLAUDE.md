# GDM Tracker — Project Guide

## What this app is
A PWA **forked from `meal-tracker`** and repurposed for **gestational diabetes (GDM)**.
It helps a pregnant user manage GDM by logging meals **carb-first** (not calorie-first),
logging **blood glucose** readings against doctor-set targets, and surfacing the
**meal → glucose-response** relationship over time. Deploys to GitHub Pages at
`PrinceNightshade/gdm-tracker` (`/gdm-tracker` base path). No backend of its own —
Firebase for auth/sync, localStorage as the primary data store.

> Forked 2026-05-31 from meal-tracker. The two apps are independent repos and deploys.
> They currently share the same Firebase project (`meal-tracker-f3bea`); data is
> scoped per Google account (`users/{userId}`), so accounts stay isolated.

## Why this is a fork, not a mode
Weight loss is **contraindicated in pregnancy**, so the parent app's entire weight-loss
framing (TDEE, deficit goals, the Weight tab) is wrong here. Rather than bolt a mode
toggle onto meal-tracker, this is a clean fork so the GDM app can speak its own language:
carbs, glucose, and in-range rates.

## Tech stack
Identical to meal-tracker: Vanilla JS (ES modules), Firebase (Auth + Firestore),
Service Worker PWA, GitHub Pages, Open Food Facts + USDA APIs, CSS custom properties.
No build step — edit files directly, push to deploy.

## Core design decisions (GDM-specific)
- **Glucose unit: mg/dL.** Targets like fasting <95, 1hr post-meal <140, 2hr <120.
  (Decided with the user; her meter/OB use mg/dL.) Not building mmol/L for v1.
- **Targets are doctor-set and configurable.** Never hard-code fasting / post-meal
  thresholds or the post-meal window — the OB sets these and they vary per patient.
  Default to common values, let her override on the Goals page.
- **Carb-first.** Carbs are the hero metric; calories demoted (kept, not deleted).
  Goals are per-meal carb budgets (typical: ~30g breakfast, ~45g lunch/dinner, snacks).
- **Glucose tab replaces the Weight tab.** Same localStorage + Firestore pattern.
  Fast 4×/day entry (fasting + post-breakfast/lunch/dinner), color-coded vs targets.
- **Meal ↔ glucose pairing is the payoff.** Auto-pair each post-meal reading to the
  meal that preceded it (meal type + time window) to show which foods spike her.
- **Reminders: no in-app timers.** iOS PWAs can't fire reliable notifications when
  closed. Instead, logging a meal offers a one-tap **calendar event with a native
  alarm** (downloadable .ics) so the OS fires the "test now" reminder. Works offline.

## Inherited decisions from meal-tracker (still apply)
Popup-only auth (no redirect); two-phase food search; `COMMON_FOODS` local array;
SW cache auto-versioned from git SHA in CI; Pulse design system; dismiss-with-X
sticky blocklist; Goals autosave; profile bottom-sheet. See git history / parent
repo for rationale.

## Phase roadmap
- [x] **Phase 0 — Fork & rebrand.** Copy app to `gdm-tracker`, rewire `/meal-tracker`
      → `/gdm-tracker` base paths, manifest/SW/title rebrand, fresh git repo.
- [x] **Phase 1 — Carb-first reframe.** Carbs is the hero ring (green at/under
      budget, red over); calories demoted into the macro grid. Goals page rebuilt:
      Daily Carb Budget, Per-Meal Carb Budgets (B/L/D/Snack), Other Nutrition
      (protein/fat/sugar/calories), and Glucose Targets (fasting + post-meal +
      1hr/2hr window, all doctor-configurable). Removed TDEE/activity-level/
      weight-goal machinery from Goals. New store helpers: `getMealCarbTarget`,
      `getGlucoseTargets`, `getMealCarbs`. (Weight tab still present — replaced in
      Phase 2.)
- [x] **Phase 2 — Glucose tab.** Replaced the Weight tab. Timestamped readings
      (flat `mt_glucose` array; `ts` epoch is source of truth for date+time so
      Phase 3 pairing is a timestamp compare). Quick-entry card: big number +
      reading-type chips (smart default by time of day via `suggestGlucoseType`)
      + "Add reading". Readings color-coded vs the applicable target (fasting →
      `glucoseFasting`, post-meal → `glucosePostMeal`): green in-range, red over.
      Selected-day log follows the date navigator; 7-day stats strip (in-range %,
      avg fasting, avg post-meal). Firestore sync at `data/glucose`. Nav guarded
      against legacy `'weight'` view. Store: `addGlucoseReading`,
      `removeGlucoseReading`, `getGlucoseForDate`, `getGlucoseStats`,
      `isGlucoseInRange`. NOTE: `getWeight*` store fns are now dead (no UI caller)
      — safe to prune in a later cleanup.
- [x] **Retroactive entry.** The glucose entry card has an editable date+time
      (`<input type="datetime-local">`, defaults to now on the viewed day, `max`
      = now). Adding a reading uses that timestamp, clamps a future time back to
      now, and re-navigates to the day the reading landed on so she sees it
      appear. Lets her backfill missed readings with accurate times — also a
      prerequisite for the Phase 5 time-of-day logbook grid.
- [x] **Phase 3 — Meal ↔ glucose insights (scope A+B).** The payoff loop.
      (A) Daily view: each meal card shows its paired post-meal reading — green
      "In range" / amber "Above target" vs the post-meal target — or, if carbs
      are logged but no reading yet (today only), a dashed "Test ~Nhr after
      eating" nudge. (B) Glucose tab: "By meal" breakdown card with avg + in-range
      rate per meal type and a 7/14/30-day window toggle (default 14). Above-target
      tone softened from red to amber app-wide (badges + readings log). Pairing is
      type+date match (latest reading of that type that day); timestamps allow a
      tighter time-window later with no migration. Store: `getReadingForMeal`,
      `getGlucoseByMealType`, `mealTypeToGlucoseType`. ui.js stays store-free —
      app.js builds a plain `pairing` descriptor passed to `renderMealSection`.
      Scope C (repurpose carousel insight slide) deferred.
- [x] **Phase 4 — Calendar handoff.** The "Test ~Nhr after eating" hint badge
      (shown when carbs are logged but no reading yet, today only) now carries a
      "Remind me" button. Tapping it builds an `.ics` (`js/calendar.js`,
      `buildTestReminderICS` + `downloadICS`) with a `VALARM` (`ACTION:DISPLAY`,
      `TRIGGER:PT0S`) at now + her post-meal window, and the OS fires a native
      Calendar alarm even with the PWA closed. Pure string-gen → offline, no
      backend — the deliberate alternative to in-app timers (iOS PWAs can't fire
      reliable background notifications). `calendar.js` added to the SW precache.
      VERIFY ON DEVICE: confirmed in-browser that the .ics is valid and DTSTART =
      now+1hr; the "iOS opens Calendar + alarm actually fires" step can only be
      confirmed on her iPhone. If the blob download doesn't surface the Calendar
      import sheet on iOS, swap `downloadICS` for a `data:text/calendar` nav.
- [x] **Phase 5 — Doctor export.** "Export for appointment" button at the foot of
      the Glucose tab opens a full-screen report overlay (`#report-overlay`).
      `js/export.js` (pure data→string, store/DOM-free): `buildGlucoseGrid` →
      date×slot logbook (Fasting / After B/L/D/Snack) showing the latest reading
      per slot with above-target flagged; `buildCSV` → every raw reading
      (RFC-4180, CRLF); `filterByDays`. Report has a summary band (in-range %, avg
      fasting, avg post-meal), 7/14/30/All window toggle, an "Include meals"
      checkbox (carbs-per-meal companion table), **Print / Save PDF**
      (`window.print()` + an `@media print` block that hides all app chrome and
      prints only the report in black-on-white), and **Download CSV** (reuses
      `downloadICS` blob helper). CSV keeps every reading even when the grid
      collapses a slot to its latest. Note: checkbox state is set via the
      `.checked` PROPERTY, not `setAttribute` (attribute presence ignores value).
- [x] **Per-meal carb readout (post-launch).** Her OB prescribed 30 g carbs per
      main meal, 15 g snacks. `DEFAULT_GOALS` updated to match
      (carbsBreakfast/Lunch/Dinner = 30, carbsSnack = 15). Each Daily meal card
      now leads with **carbs vs that meal's budget** as the primary number,
      color-coded green (≤80%) / amber (≥80%) / red (over) — a budget is a
      ceiling, so over = concern — with calories demoted to small "N kcal" text.
      The per-meal target rides the `pairing` descriptor into `renderMealSection`
      so ui.js stays store-free; `getMealCarbTarget` supplies it. NOTE on
      defaults: changing `DEFAULT_GOALS` only affects accounts with no saved
      goals yet. If she already saved goals on her phone before this deploy, set
      breakfast/lunch/dinner = 30 and snacks = 15 on her Goals page.
- [x] **Code-review fixes (Jun 2026).** (1) `getStreak` built date keys via
      `toISOString()` (UTC) — evenings US time it pointed at tomorrow; now uses
      the local `todayStr()`/`shiftDate()` keys like the rest of the app.
      (2) **In-range is now strict** (`value < target`) everywhere — store,
      meal badges, report grid, CSV — matching the on-screen "target <95/<140"
      copy; a reading exactly at the limit flags as above (conservative).
      (3) CSV export downloads as `text/csv` via new generic `downloadBlob`
      (was reusing `downloadICS`'s `text/calendar` MIME — iOS could route it to
      Calendar import). (4) Goals: sex-toggle save selector scoped with
      `[data-profile="sex"]` (could previously grab the 1hr/2hr glucose toggle
      when sex unset and save sex='1'); clearing a glucose-target field falls
      back to defaults instead of saving 0 (which made every reading "above").
      (5) SW precache completed (common-foods, export, firebase, pulse-theme,
      sw-manager, icons). (6) Pruned dead `analytics.js`/`ui-analytics.js` and
      unused redirect-auth imports. (7) Insight-card bars now scale to actual
      protein vs goal (was `Math.random()`) with real weekday labels.
- [x] **Add-food modal UX (Jun 2026, mirrored in meal-tracker).** (1) Search
      scroll fires once per query in `doSearch` (not on phase-2 API append) and
      `.search-results` has `scroll-margin-top: 64px` so the top result isn't
      tucked under the sticky search row. (2) iOS focus auto-zoom fixed: all
      form inputs ≥16px + `max(16px, 1em)` element guard + `maximum-scale=1`
      viewport (auto-zoom only; user pinch still works). (3) Search dedup uses
      `normalizeFoodKey` (api.js: lowercase, accent-strip, collapse
      punctuation/whitespace) across api.js + app.js `seen` sets; store.js
      blocklist matching left exact-lowercase on purpose.

## Security
Firestore rules unchanged from parent: all reads/writes scoped to `users/{userId}`
where `request.auth.uid == userId`; unauthenticated requests denied. Project
`meal-tracker-f3bea`. If a dedicated GDM Firebase project is created later, update
`js/firebase.js` and the authorized domains.

## Deploy
**LIVE: https://princenightshade.github.io/gdm-tracker/** (public repo
`PrinceNightshade/gdm-tracker`, GitHub Pages via Actions). Push to `main` →
`.github/workflows/test.yml` ("Validate and Deploy") runs the `validate` job
(JS syntax + SW structure) then `deploy` (SHA-stamps the SW cache to
`gdm-tracker-<sha>` and publishes `js/ css/ icons/ index.html manifest.json
sw.js`). The fork has no `tests/`, so the old test job was removed.

**Verified on first deploy:** SW path `/gdm-tracker/sw.js` serves 200 as
application/javascript (registers cleanly — the local 404s were only a
path mismatch); manifest scope/start_url = `/gdm-tracker/`; SW cache SHA
matches HEAD.

**Still to confirm in prod (on her iPhone):** PWA add-to-home-screen +
offline; Google sign-in popup (iOS standalone); Phase 4 .ics → Calendar
alarm actually fires; Phase 5 Print/Save-PDF on iOS Safari.

**Firebase: shared `meal-tracker-f3bea` project (intentional).** Data is
isolated per Google account (`users/{uid}`), so her account's data never
touches the meal-tracker data. Same origin (`princenightshade.github.io`) is
already an authorized auth domain, so sign-in worked with zero Firebase
changes. ONE caveat: don't sign the *same* Google account into both apps —
they'd share `data/goals` (different shapes) and `days/{date}` and clobber
each other. She uses her own account on gdm-tracker; that's the whole
mitigation. Split to a dedicated project later if desired (swap
`js/firebase.js` config only).
