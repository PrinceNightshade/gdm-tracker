// app.js — Main entry point
import * as store from './store.js';
import { searchCommonFoods, searchFoodsFromAPI, lookupBarcode, analyzePhoto, debounce, getCommonFood, normalizeFoodKey } from './api.js';
import * as ui from './ui.js';
import * as fb from './firebase.js';
import { initSW } from './sw-manager.js';
import { buildTestReminderICS, downloadICS, downloadBlob } from './calendar.js';
import { buildGlucoseGrid, buildCSV, filterByDays, SLOTS } from './export.js';

let currentDate = ui.todayStr();
let currentView = 'daily'; // daily | glucose | goals
let glucoseBreakdownDays = 14; // window for the Glucose-tab by-meal breakdown (7/14/30)
let currentInsightIndex = 0; // for cycling through carousel insight cards
let activeCameraStream = null; // track live camera so closeModal can stop it
let activeScanTimer = null; // barcode poll loop — cleared alongside the camera
let activeScanVideo = null; // <video> preview element — paused/detached on stop
let currentUser = null; // tracked separately from button rendering

// ── Init ──

document.addEventListener('DOMContentLoaded', () => {
  // Deduplicate favorites that accumulated from the add-without-check bug
  store.replaceFavorites(store.getFavorites());
  initTheme();
  initVisibilityLog();
  initSW(ui.$);
  if (store.isUnderage()) {
    renderAgeGate();
    return;
  }
  render();
  bindNav();
  initAuth();
});

// ── Visibility diagnostics ──
// Temporary instrument to check whether iOS Screen Time's multi-hour bars
// reflect the page genuinely staying visible, or an iOS PWA mis-attribution.
// Writes a rolling log of visibility/focus transitions to localStorage
// (mt_vis_log). Inspect with: JSON.parse(localStorage.getItem('mt_vis_log'))
// Safe to remove once the question is settled.
function initVisibilityLog() {
  const KEY = 'mt_vis_log';
  const MAX = 200; // cap so the log can't grow unbounded

  function record(event) {
    let log;
    try { log = JSON.parse(localStorage.getItem(KEY)) || []; } catch { log = []; }
    log.push({ t: new Date().toISOString(), event, state: document.visibilityState });
    if (log.length > MAX) log = log.slice(-MAX);
    try { localStorage.setItem(KEY, JSON.stringify(log)); } catch { /* quota — ignore */ }
    // Sync up so the log is reviewable off-device (no-op until signed in).
    fb.pushDiag(log);
  }

  record('load');
  document.addEventListener('visibilitychange', () => record('visibilitychange'));
  window.addEventListener('focus', () => record('focus'));
  window.addEventListener('blur', () => record('blur'));
  window.addEventListener('pagehide', () => record('pagehide'));
}

// ── Theme ──

function initTheme() {
  // pulse-theme.js already applies the theme before paint.
  // This is a no-op kept for structural symmetry.
}

function getCurrentTheme() {
  const root = document.documentElement;
  if (root.classList.contains('light')) return 'light';
  if (root.classList.contains('dark')) return 'dark';
  return 'auto';
}

function setTheme(theme) {
  if (window.Pulse) {
    window.Pulse.applyTheme(theme);
  } else {
    const root = document.documentElement;
    root.classList.remove('dark', 'light');
    if (theme !== 'auto') {
      root.classList.add(theme);
      localStorage.setItem('mt_theme', theme);
    } else {
      localStorage.removeItem('mt_theme');
    }
  }
}

// ── Auth ──

function initAuth() {
  fb.handleRedirectResult(); // handle mobile redirect sign-in return
  renderProfileButton();
  fb.onUserChange(async user => {
    currentUser = user;
    renderProfileButton();
    if (user) {
      showToast('Signed in — syncing...');
      await fb.pullFromCloud(store);
      render();
      showToast('Synced');
    }
  });
}

function renderProfileButton() {
  const btn = ui.$('#btn-profile');
  if (!btn) return;
  if (currentUser) {
    const name = currentUser.displayName?.split(' ')[0] || 'Account';
    // Show single initial in the round button, full name on screen reader
    btn.textContent = name.charAt(0).toUpperCase();
    btn.setAttribute('aria-label', name);
  } else {
    btn.textContent = '?';
    btn.setAttribute('aria-label', 'Sign in');
  }
  btn.onclick = openProfileSheet;
}

function openProfileSheet() {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';

  const sheet = ui.el('div', { className: 'profile-sheet' });

  // Theme row — use Pulse.renderThemeToggle if available, fall back to inline
  const themeRow = ui.el('div', { className: 'profile-sheet-row' }, [
    ui.el('span', { className: 'label', textContent: 'Theme' }),
  ]);
  const themeContainer = ui.el('div');
  if (window.Pulse) {
    window.Pulse.renderThemeToggle(themeContainer);
  } else {
    const current = getCurrentTheme();
    const toggleGroup = ui.el('div', { className: 'toggle-group' });
    ['light', 'dark', 'auto'].forEach(opt => {
      const btn = ui.el('button', {
        className: `toggle-btn${current === opt ? ' active' : ''}`,
        textContent: opt[0].toUpperCase() + opt.slice(1),
        onClick: () => { setTheme(opt); openProfileSheet(); },
      });
      toggleGroup.appendChild(btn);
    });
    themeContainer.appendChild(toggleGroup);
  }
  themeRow.appendChild(themeContainer);
  sheet.appendChild(themeRow);

  // Accent picker row
  const accentRow = ui.el('div', { className: 'sheet-row sheet-row--block' }, [
    ui.el('div', { className: 'sheet-row__label', textContent: 'ACCENT' }),
  ]);
  const accentContainer = ui.el('div', { className: 'accent-picker' });
  if (window.Pulse) {
    window.Pulse.renderAccentPicker(accentContainer);
  }
  accentRow.appendChild(accentContainer);
  sheet.appendChild(accentRow);

  // Account row
  if (currentUser) {
    sheet.appendChild(ui.el('div', { className: 'profile-sheet-row' }, [
      ui.el('span', { className: 'label', textContent: 'Account' }),
      ui.el('span', { className: 'value', textContent: currentUser.email || currentUser.displayName || 'Signed in' }),
    ]));
    sheet.appendChild(ui.el('button', {
      className: 'btn-secondary',
      textContent: 'Sign out',
      onClick: async () => {
        await fb.signOutUser();
        showToast('Signed out');
        closeModal();
      },
    }));
  } else {
    sheet.appendChild(ui.el('div', { className: 'profile-sheet-row' }, [
      ui.el('span', { className: 'label', textContent: 'Account' }),
      ui.el('span', { className: 'value', textContent: 'Sync across devices' }),
    ]));
    sheet.appendChild(ui.el('button', {
      className: 'btn-primary',
      textContent: 'Sign in with Google',
      onClick: async () => {
        try {
          await fb.signInWithGoogle();
          closeModal();
        } catch (e) {
          showToast('Sign in failed: ' + (e.code || e.message || 'unknown error'));
        }
      },
    }));
  }

  modalBody.appendChild(ui.el('h2', { textContent: 'Profile' }));
  modalBody.appendChild(sheet);
  modal.classList.add('open');
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

function bindNav() {
  // btn-prev and btn-next are rendered dynamically inside the hero card —
  // use event delegation on .app so the handlers survive re-renders.
  ui.$('.app').addEventListener('click', (e) => {
    const prev = e.target.closest('#btn-prev');
    const next = e.target.closest('#btn-next');
    if (prev) {
      currentDate = ui.shiftDate(currentDate, -1);
      render();
    } else if (next && !next.disabled) {
      currentDate = ui.shiftDate(currentDate, 1);
      render();
    }
  });
  ui.$('#btn-today').addEventListener('click', () => {
    currentDate = ui.todayStr();
    render();
  });
  ui.$('#nav-daily').addEventListener('click', () => switchView('daily'));
  ui.$('#nav-goals').addEventListener('click', () => switchView('goals'));
  ui.$('#nav-glucose').addEventListener('click', () => switchView('glucose'));
}

const KNOWN_VIEWS = ['daily', 'glucose', 'goals'];

function switchView(view) {
  // Guard against stale/unknown view names (e.g. legacy 'weight') so the app
  // never renders a blank screen.
  currentView = KNOWN_VIEWS.includes(view) ? view : 'daily';
  ui.$$('.nav-btn').forEach(b => b.classList.toggle('active', b.id === `nav-${currentView}`));
  render();
}

// ── Age Gate ──

function renderAgeGate() {
  ui.$('.app').innerHTML = '';
  ui.$('.bottom-nav').style.display = 'none';

  const gate = ui.el('div', { className: 'age-gate' }, [
    ui.el('h1', { textContent: 'GDM Tracker' }),
    ui.el('p', { textContent: 'This app is designed for adults 20 and older. It is not intended for use by children or teenagers.' }),
    ui.el('p', { className: 'age-gate-sub', textContent: 'If you believe this is an error, update your birth year in your profile.' }),
  ]);
  ui.$('.app').appendChild(gate);
}

// ── Render ──

function render() {
  const today = ui.todayStr();
  const isToday = currentDate === today;

  // Date nav — title is compact date (no year), eyebrow is day-of-week or "TODAY"
  const dateObj = new Date(currentDate + 'T12:00:00');
  const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase();
  const compactDate = ui.formatDateCompact(currentDate);

  const titleEl = ui.$('#date-display');
  const eyebrowEl = ui.$('#date-eyebrow');
  if (titleEl) {
    // Show month+day as title; eyebrow shows day name or "TODAY"
    if (isToday) {
      titleEl.textContent = 'Today';
      if (eyebrowEl) eyebrowEl.textContent = dayName;
    } else {
      // e.g. "Mon, May 26" — strip the day from formatDateCompact for title
      const d = new Date(currentDate + 'T12:00:00');
      const monthDay = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      titleEl.textContent = monthDay;
      if (eyebrowEl) eyebrowEl.textContent = dayName;
    }
  }

  // "TODAY" button hides when on today
  const todayBtn = ui.$('#btn-today');
  if (todayBtn) todayBtn.classList.toggle('hidden', isToday);

  // Streak pill — show when streak > 0
  const streakPill = ui.$('#streak-pill');
  if (streakPill) {
    const streak = store.getStreak();
    const show = streak > 0;
    streakPill.classList.toggle('hidden', !show);
    const boldEl = streakPill.querySelector('b');
    if (boldEl) boldEl.textContent = streak;
  }

  if (currentView === 'daily') renderDaily();
  else if (currentView === 'goals') renderGoals();
  else if (currentView === 'glucose') renderGlucose();

  // Update prev/next disable state after renderDaily() creates the buttons
  const nextBtn = ui.$('#btn-next');
  if (nextBtn) nextBtn.disabled = currentDate >= today;
}

// ── Daily View ──

function renderDaily() {
  const container = ui.$('#view-content');
  container.innerHTML = '';

  const goals  = store.getGoals();
  const totals = store.getDayTotals(currentDate);
  const day    = store.getDay(currentDate);

  // Get last-7-days totals for the insight card chart
  let totals7 = [];
  let last7 = null;
  try {
    last7 = store.getLast7Days(currentDate).slice(0, 7);
    totals7 = last7.map(d => store.getDayTotals(d));
  } catch (e) { /* graceful degradation */ }

  // Carousel (rings card + insight card) — no wrapping .daily-summary needed
  container.appendChild(ui.renderDailySummaryCarousel(totals, goals, [], 0, totals7, last7));

  // Action row: water chip | scan | log
  const waterChip = ui.renderWaterChip(store.getWater(currentDate), {
    onAdd: () => {
      store.addGlass(currentDate);
      fb.pushDay(currentDate, store.getDay(currentDate));
      render();
    },
    onSet: (count) => {
      store.setWater(currentDate, count);
      fb.pushDay(currentDate, store.getDay(currentDate));
      render();
    },
  });

  const scanBtn = ui.el('button', {
    className: 'action-btn',
    type: 'button',
    onClick: () => openBarcodeScanner(null),  // no meal preselected — scanner picks up from here
  });
  // SVG scan icon
  const scanSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  scanSvg.setAttribute('width', '16'); scanSvg.setAttribute('height', '16');
  const scanUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  scanUse.setAttribute('href', '#i-scan');
  scanSvg.appendChild(scanUse);
  const scanIconEl = ui.el('span', { className: 'ico ico--accent' });
  scanIconEl.appendChild(scanSvg);
  scanBtn.appendChild(scanIconEl);
  scanBtn.appendChild(document.createTextNode(' Scan'));

  const logBtn = ui.el('button', {
    className: 'action-btn action-btn--primary',
    type: 'button',
    onClick: () => openAddFoodModal(null),  // null = no meal preselected
  });
  const boltSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  boltSvg.setAttribute('width', '14'); boltSvg.setAttribute('height', '14');
  const boltUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  boltUse.setAttribute('href', '#i-bolt');
  boltSvg.appendChild(boltUse);
  logBtn.appendChild(boltSvg);
  logBtn.appendChild(document.createTextNode(' Log'));

  const actionRow = ui.el('div', { className: 'action-row' }, [waterChip, scanBtn, logBtn]);
  container.appendChild(actionRow);

  // Spacer
  container.appendChild(ui.el('div', { style: 'height:12px' }));

  // Meals
  const favorites = store.getFavorites();
  const mealCallbacks = {
    onAdd:        (mealType) => openAddFoodModal(mealType),
    onRemove:     (mealType, foodId) => {
      store.removeFoodFromMeal(currentDate, mealType, foodId);
      fb.pushDay(currentDate, store.getDay(currentDate));
      render();
    },
    onToggleFav:  (food, adding, mealType) => {
      if (adding) {
        store.addFavorite({ ...food, mealType });
        showToast('Added to favorites');
      } else {
        const fav = store.getFavorites().find(f => f.name === food.name);
        if (fav) store.removeFavorite(fav.favId);
        showToast('Removed from favorites');
      }
      fb.pushFavorites(store.getFavorites());
    },
    onFoodClick:  (mealType, food) => openFoodDetailsModal(mealType, food),
  };

  const glucoseTargets = store.getGlucoseTargets();
  const isToday = currentDate === ui.todayStr();

  for (const mealType of ['breakfast', 'lunch', 'dinner', 'snacks']) {
    const enrichedFoods = day.meals[mealType].map(food => {
      const commonFood = getCommonFood(food.name);
      return commonFood ? { ...commonFood, ...food } : food;
    });

    // Phase 3: pair this meal with its post-meal glucose reading (the payoff:
    // what I ate then what it did). If carbs are logged but no reading yet,
    // and we are on today, show a gentle nudge to test (no notifications --
    // iOS PWA cannot fire those reliably; the calendar handoff is Phase 4).
    const reading = store.getReadingForMeal(currentDate, mealType);
    const carbs = store.getMealCarbs(currentDate, mealType);
    let pairing = null;
    if (reading) {
      pairing = {
        reading: { value: reading.value, status: store.isGlucoseInRange(reading) ? 'in' : 'above' },
        target: glucoseTargets.postMeal,
      };
    } else if (carbs > 0 && isToday) {
      // Phase 4: offer a one-tap calendar handoff. iOS PWAs can't fire reliable
      // background notifications, so instead of an in-app timer we generate an
      // .ics with a native alarm at test time (now + her post-meal window). The
      // OS fires the reminder even with the app closed.
      pairing = {
        hint: `Test ~${glucoseTargets.window}hr after eating`,
        target: glucoseTargets.postMeal,
        onRemind: () => {
          const testTime = new Date(Date.now() + glucoseTargets.window * 60 * 60 * 1000);
          const ics = buildTestReminderICS({
            mealType,
            testTime,
            target: glucoseTargets.postMeal,
            window: glucoseTargets.window,
          });
          downloadICS(ics, `glucose-test-${mealType}.ics`);
          const at = testTime.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
          showToast(`Reminder set for ${at}`);
        },
      };
    }

    // Always pass the per-meal carb budget so the card can color carbs vs target,
    // independent of whether there's a glucose reading/hint to show.
    const carbTarget = store.getMealCarbTarget(mealType);
    if (carbTarget != null) {
      pairing = { ...(pairing || {}), carbTarget };
    }

    container.appendChild(ui.renderMealSection(mealType, enrichedFoods, mealCallbacks, favorites, pairing));
  }
}

// ── Goals View ──

function renderGoals() {
  const container = ui.$('#view-content');
  container.innerHTML = '';

  const profile = store.getProfile();
  const goals = store.getGoals();
  const profileFilled = !!(profile.sex && profile.birthYear && profile.heightFt);

  // ── Profile Section ──
  const saveProfile = (input) => {
    const updated = {};
    const activeSex = ui.$('.toggle-btn.active[data-profile="sex"]', container);
    updated.sex = activeSex ? activeSex.dataset.value : null;
    const byInput = ui.$('[data-profile="birthYear"]', container);
    updated.birthYear = byInput.value ? parseInt(byInput.value) : null;
    const ftInput = ui.$('[data-profile="heightFt"]', container);
    updated.heightFt = ftInput.value ? parseInt(ftInput.value) : null;
    const inInput = ui.$('[data-profile="heightIn"]', container);
    updated.heightIn = inInput.value ? parseInt(inInput.value) : null;
    // Current weight lives on the profile (clinically relevant in pregnancy);
    // it rides the existing profile cloud sync — no separate weight store.
    const weightInput = ui.$('[data-profile="weight"]', container);
    updated.currentWeight = weightInput && weightInput.value ? parseFloat(weightInput.value) : null;
    store.saveProfile(updated);
    fb.pushProfile(updated);

    if (store.isUnderage()) {
      renderAgeGate();
      return;
    }

    flashSaved(input);
  };

  const currentWeight = profile.currentWeight;
  const profileSummary = profileFilled
    ? `${profile.sex === 'male' ? 'M' : 'F'} · ${profile.heightFt}'${profile.heightIn || 0}"${currentWeight ? ` · ${currentWeight} lbs` : ''}`
    : null;

  const profileContent = ui.el('div', { className: 'collapsible-content' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Sex' }),
      ui.el('div', { className: 'toggle-group' }, [
        ui.el('button', {
          className: `toggle-btn ${profile.sex === 'male' ? 'active' : ''}`,
          textContent: 'Male',
          dataset: { profile: 'sex', value: 'male' },
          onClick: (e) => { selectToggle(e.target); saveProfile(e.target); },
        }),
        ui.el('button', {
          className: `toggle-btn ${profile.sex === 'female' ? 'active' : ''}`,
          textContent: 'Female',
          dataset: { profile: 'sex', value: 'female' },
          onClick: (e) => { selectToggle(e.target); saveProfile(e.target); },
        }),
      ]),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Birth year' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: profile.birthYear || '',
        placeholder: 'e.g. 1990',
        dataset: { profile: 'birthYear' },
        onBlur: (e) => saveProfile(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Height' }),
      ui.el('div', { className: 'height-inputs' }, [
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          value: profile.heightFt || '',
          placeholder: 'ft',
          dataset: { profile: 'heightFt' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'ft' }),
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          value: profile.heightIn || '',
          placeholder: 'in',
          dataset: { profile: 'heightIn' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'in' }),
      ]),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Current weight' }),
      ui.el('div', { className: 'height-inputs' }, [
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          style: 'width:72px',
          value: profile.currentWeight || '',
          placeholder: 'lbs',
          step: '0.1',
          dataset: { profile: 'weight' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'lbs' }),
      ]),
    ]),
  ]);

  container.appendChild(ui.collapsible('Profile', profileSummary, profileContent, { startOpen: !profileFilled }));

  // ── Carb-first goals ──
  // One save handler for every numeric goal input. Carbs is the hero metric;
  // calories are kept for context but demoted. Glucose targets save separately.
  const saveNutritionGoals = (input) => {
    const updated = { ...store.getGoals() };
    ui.$$('.input-goal[data-key]', container).forEach(inp => {
      const k = inp.dataset.key;
      const val = inp.value.trim();
      updated[k] = parseInt(val) || 0;
    });
    store.saveGoals(updated);
    fb.pushGoals(updated);
    flashSaved(input);
  };

  const goalRow = (label, key, unit) => ui.el('div', { className: 'goal-row' }, [
    ui.el('label', { textContent: `${label} (${unit})` }),
    ui.el('input', {
      type: 'number',
      className: 'input-goal',
      value: goals[key] != null ? String(goals[key]) : '',
      dataset: { key },
      onBlur: (e) => saveNutritionGoals(e.target),
    }),
  ]);

  // Daily carb budget — the hero metric
  const carbContent = ui.el('div', { className: 'collapsible-content' }, [
    goalRow('Daily carbs', 'carbs', 'g'),
  ]);
  container.appendChild(ui.collapsible('Daily Carb Budget', `${goals.carbs}g / day`, carbContent, { startOpen: true }));

  // Per-meal carb budgets (GDM is managed per meal, not just per day)
  const mealCarbContent = ui.el('div', { className: 'collapsible-content' }, [
    goalRow('Breakfast', 'carbsBreakfast', 'g'),
    goalRow('Lunch', 'carbsLunch', 'g'),
    goalRow('Dinner', 'carbsDinner', 'g'),
    goalRow('Snacks', 'carbsSnack', 'g'),
  ]);
  const mealCarbSummary = [goals.carbsBreakfast, goals.carbsLunch, goals.carbsDinner, goals.carbsSnack]
    .map(v => (v != null ? v : '-')).join(' / ') + ' g';
  container.appendChild(ui.collapsible('Per-Meal Carb Budgets', mealCarbSummary, mealCarbContent, { startOpen: false }));

  // Secondary nutrition — protein/fat/sugar, with calories for context only
  const otherContent = ui.el('div', { className: 'collapsible-content' }, [
    goalRow('Protein', 'protein', 'g'),
    goalRow('Fat', 'fat', 'g'),
    goalRow('Added sugar', 'addedSugars', 'g'),
    goalRow('Calories', 'calories', 'cal'),
  ]);
  container.appendChild(ui.collapsible('Other Nutrition', `${goals.protein}g protein, ${goals.fat}g fat`, otherContent, { startOpen: false }));

  // ── Glucose Targets (set by her OB; doctor-configurable) ──
  const glucose = store.getGlucoseTargets();

  const saveGlucoseGoals = (input) => {
    const updated = { ...store.getGoals() };
    const f = ui.$('[data-glucose="fasting"]', container);
    const p = ui.$('[data-glucose="postMeal"]', container);
    if (f) {
      const val = parseInt(f.value);
      updated.glucoseFasting = (Number.isFinite(val) && val > 0) ? val : store.DEFAULT_GOALS.glucoseFasting;
    }
    if (p) {
      const val = parseInt(p.value);
      updated.glucosePostMeal = (Number.isFinite(val) && val > 0) ? val : store.DEFAULT_GOALS.glucosePostMeal;
    }
    const activeWin = ui.$('.glucose-window .toggle-btn.active', container);
    if (activeWin) updated.postMealWindow = parseInt(activeWin.dataset.value);
    store.saveGoals(updated);
    fb.pushGoals(updated);
    if (input) flashSaved(input);
  };

  const windowToggle = ui.el('div', { className: 'toggle-group glucose-window' }, [1, 2].map(h =>
    ui.el('button', {
      className: `toggle-btn ${glucose.window === h ? 'active' : ''}`,
      textContent: `${h} hr`,
      dataset: { value: String(h) },
      onClick: (e) => { selectToggle(e.target); saveGlucoseGoals(); },
    })
  ));

  const glucoseContent = ui.el('div', { className: 'collapsible-content' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Fasting / pre-meal (mg/dL)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: String(glucose.fasting),
        dataset: { glucose: 'fasting' },
        onBlur: (e) => saveGlucoseGoals(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Post-meal (mg/dL)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: String(glucose.postMeal),
        dataset: { glucose: 'postMeal' },
        onBlur: (e) => saveGlucoseGoals(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Test after meals' }),
      windowToggle,
    ]),
  ]);

  container.appendChild(ui.collapsible('Glucose Targets', `Fasting <${glucose.fasting}, ${glucose.window}hr <${glucose.postMeal} mg/dL`, glucoseContent, { startOpen: false }));

  // AI Food Analysis collapsible — paused pending monetization decision
}

function selectToggle(btn) {
  const group = btn.parentElement;
  ui.$$('.toggle-btn', group).forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

// ── Glucose View ──

// Format a Date as the local value a <input type="datetime-local"> expects:
// "YYYY-MM-DDTHH:MM" in local time (no zone suffix).
function localDateTimeValue(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
         `T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Local YYYY-MM-DD for a timestamp (matches store's date keys / todayStr()).
function dateKeyForTs(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function renderGlucose() {
  const container = ui.$('#view-content');
  container.innerHTML = '';

  const targets = store.getGlucoseTargets();
  const dayReadings = store.getGlucoseForDate(currentDate).slice().reverse(); // newest first
  const stats = store.getGlucoseStats(7);

  const section = ui.el('div', { className: 'glucose-view' });

  // ── Quick entry card ──
  const defaultType = store.suggestGlucoseType();

  const valueInput = ui.el('input', {
    type: 'number',
    inputmode: 'numeric',
    className: 'glucose-input',
    placeholder: '—',
    min: '20',
    max: '600',
  });

  const typeToggle = ui.el('div', { className: 'glucose-type-group' },
    store.GLUCOSE_TYPES.map(t =>
      ui.el('button', {
        className: `chip glucose-type ${t === defaultType ? 'active' : ''}`,
        type: 'button',
        textContent: t === 'fasting' ? 'Fasting' : ui.capitalize(t),
        dataset: { gtype: t },
        onClick: (e) => {
          ui.$$('.glucose-type', section).forEach(b => b.classList.remove('active'));
          e.currentTarget.classList.add('active');
        },
      })
    )
  );

  // Editable date + time so readings can be logged retroactively with an
  // accurate moment (meters batch; she may log this evening's lunch reading,
  // or backfill yesterday). Defaults to the current clock time on the date
  // being viewed. <input type="datetime-local"> = native, offline, no deps.
  const dtDefault = new Date();
  if (currentDate !== ui.todayStr()) {
    const d = new Date(currentDate + 'T12:00:00');
    d.setHours(dtDefault.getHours(), dtDefault.getMinutes(), 0, 0);
    dtDefault.setTime(d.getTime());
  }
  const dtInput = ui.el('input', {
    type: 'datetime-local',
    className: 'glucose-datetime',
    value: localDateTimeValue(dtDefault),
    max: localDateTimeValue(new Date()), // can't log a reading in the future
  });

  const addBtn = ui.el('button', {
    className: 'btn-primary glucose-add-btn',
    type: 'button',
    textContent: 'Add reading',
    onClick: () => {
      const raw = valueInput.value.trim();
      const value = parseFloat(raw);
      if (!raw || isNaN(value) || value < 20 || value > 600) {
        showToast('Enter a glucose value (20–600)');
        valueInput.focus();
        return;
      }
      const activeType = ui.$('.glucose-type.active', section);
      const type = activeType ? activeType.dataset.gtype : 'fasting';
      // Timestamp comes from the datetime field. datetime-local has no zone, so
      // `new Date(value)` parses as local time — exactly what we want.
      let ts = dtInput.value ? new Date(dtInput.value).getTime() : Date.now();
      if (isNaN(ts)) ts = Date.now();
      if (ts > Date.now()) ts = Date.now(); // guard against a future time
      store.addGlucoseReading({ value, type, ts });
      fb.pushGlucose(store.getGlucoseReadings());
      showToast('Reading added');
      // Re-render on the day the reading actually landed, so she sees it appear.
      currentDate = dateKeyForTs(ts);
      render();
    },
  });

  const entryCard = ui.el('div', { className: 'glucose-entry-card' }, [
    ui.el('div', { className: 'glucose-entry-row' }, [
      valueInput,
      ui.el('span', { className: 'glucose-unit', textContent: 'mg/dL' }),
    ]),
    typeToggle,
    ui.el('label', { className: 'glucose-datetime-row' }, [
      ui.el('span', { className: 'glucose-datetime-label', textContent: 'When' }),
      dtInput,
    ]),
    addBtn,
  ]);
  section.appendChild(entryCard);

  // ── 7-day stats strip ──
  if (stats) {
    const statsEl = ui.el('div', { className: 'glucose-stats' }, [
      ui.el('div', { className: 'stat' }, [
        ui.el('span', { className: 'stat-value', textContent: `${stats.inRangePct}%` }),
        ui.el('span', { className: 'stat-label', textContent: `In range (7d)` }),
      ]),
      stats.avgFasting !== null
        ? ui.el('div', { className: 'stat' }, [
            ui.el('span', { className: 'stat-value', textContent: `${stats.avgFasting}` }),
            ui.el('span', { className: 'stat-label', textContent: 'Avg fasting' }),
          ])
        : null,
      stats.avgPostMeal !== null
        ? ui.el('div', { className: 'stat' }, [
            ui.el('span', { className: 'stat-value', textContent: `${stats.avgPostMeal}` }),
            ui.el('span', { className: 'stat-label', textContent: 'Avg post-meal' }),
          ])
        : null,
    ]);
    section.appendChild(statsEl);
  }

  // ── By-meal breakdown (Phase 3): which meals tend to spike ──
  const breakdown = store.getGlucoseByMealType(glucoseBreakdownDays);
  const bdCard = ui.el('div', { className: 'glucose-breakdown' });
  const winBtns = ui.el('div', { className: 'glucose-window-toggle' },
    [7, 14, 30].map(d => ui.el('button', {
      className: `chip-sm ${glucoseBreakdownDays === d ? 'active' : ''}`,
      type: 'button',
      textContent: `${d}d`,
      onClick: () => { glucoseBreakdownDays = d; renderGlucose(); },
    }))
  );
  bdCard.appendChild(ui.el('div', { className: 'glucose-breakdown__head' }, [
    ui.el('span', { className: 'glucose-breakdown__title', textContent: 'By meal' }),
    winBtns,
  ]));
  if (breakdown.length === 0) {
    bdCard.appendChild(ui.el('div', {
      className: 'glucose-empty',
      textContent: `No post-meal readings in the last ${glucoseBreakdownDays} days.`,
    }));
  } else {
    breakdown.forEach(b => {
      const above = b.avg >= targets.postMeal; // strict in-range: at-limit counts as above
      bdCard.appendChild(ui.el('div', { className: `glucose-bd-row ${above ? 'above' : 'in'}` }, [
        ui.el('span', { className: 'glucose-bd-row__meal', textContent: ui.capitalize(store.glucoseTypeLabel(b.type).replace('After ', '')) }),
        ui.el('span', { className: 'glucose-bd-row__avg', textContent: String(b.avg) }),
        ui.el('span', { className: 'glucose-bd-row__rate', textContent: `${b.inRange}/${b.count} in range` }),
      ]));
    });
  }
  section.appendChild(bdCard);

  // ── Selected-day readings log ──
  const isToday = currentDate === ui.todayStr();
  const heading = isToday ? "Today's readings" : `Readings · ${ui.formatDate(currentDate)}`;
  section.appendChild(ui.el('h3', { className: 'glucose-log-title', textContent: heading }));

  if (dayReadings.length === 0) {
    section.appendChild(ui.el('div', { className: 'glucose-empty', textContent: 'No readings logged for this day.' }));
  } else {
    const inRangeToday = dayReadings.filter(store.isGlucoseInRange).length;
    section.appendChild(ui.el('div', {
      className: 'glucose-day-summary',
      textContent: `${inRangeToday} of ${dayReadings.length} in range`,
    }));

    const log = ui.el('div', { className: 'glucose-log' },
      dayReadings.map(r => {
        const inRange = store.isGlucoseInRange(r);
        const time = new Date(r.ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        const target = r.type === 'fasting' ? targets.fasting : targets.postMeal;

        const removeBtn = ui.el('button', {
          className: 'glucose-row__x',
          type: 'button',
          'aria-label': 'Delete reading',
          textContent: '×',
          onClick: () => {
            store.removeGlucoseReading(r.id);
            fb.pushGlucose(store.getGlucoseReadings());
            renderGlucose();
          },
        });

        return ui.el('div', { className: `glucose-row ${inRange ? 'in-range' : 'over'}` }, [
          ui.el('span', { className: 'glucose-row__value', textContent: String(r.value) }),
          ui.el('div', { className: 'glucose-row__meta' }, [
            ui.el('span', { className: 'glucose-row__type', textContent: store.glucoseTypeLabel(r.type) }),
            ui.el('span', { className: 'glucose-row__sub', textContent: `${time} · target <${target}` }),
          ]),
          removeBtn,
        ]);
      })
    );
    section.appendChild(log);
  }

  // ── Export for appointment (Phase 5) ──
  if (store.getGlucoseReadings().length > 0) {
    section.appendChild(ui.el('button', {
      className: 'btn-secondary glucose-export-btn',
      type: 'button',
      textContent: 'Export for appointment',
      onClick: () => openReport(),
    }));
  }

  container.appendChild(section);
}

// ── Doctor export report (Phase 5) ──

let reportDays = 14;      // window: 7 | 14 | 30 | null(all)
let reportShowMeals = true;

function openReport() {
  reportDays = 14;
  reportShowMeals = true;
  renderReport();
  const overlay = ui.$('#report-overlay');
  overlay.hidden = false;
  document.body.classList.add('report-open');
}

function closeReport() {
  ui.$('#report-overlay').hidden = true;
  document.body.classList.remove('report-open');
}

function renderReport() {
  const host = ui.$('#report-content');
  host.innerHTML = '';

  const targets = store.getGlucoseTargets();
  const all = store.getGlucoseReadings();
  const readings = filterByDays(all, reportDays);
  const { rows, summary, range } = buildGlucoseGrid(readings, targets);

  // ── Toolbar (screen only; hidden in print via CSS) ──
  const toolbar = ui.el('div', { className: 'report-toolbar' });
  toolbar.appendChild(ui.el('button', {
    className: 'report-close', type: 'button', textContent: '✕ Close',
    onClick: () => closeReport(),
  }));

  const windowToggle = ui.el('div', { className: 'report-window' },
    [['7d', 7], ['14d', 14], ['30d', 30], ['All', null]].map(([label, d]) =>
      ui.el('button', {
        className: `chip-sm ${reportDays === d ? 'active' : ''}`,
        type: 'button', textContent: label,
        onClick: () => { reportDays = d; renderReport(); },
      })
    )
  );
  toolbar.appendChild(windowToggle);

  // Set .checked as a PROPERTY (not attribute) — setAttribute('checked', false)
  // still renders checked since presence is what counts.
  const mealsCheckbox = ui.el('input', {
    type: 'checkbox',
    onChange: (e) => { reportShowMeals = e.target.checked; renderReport(); },
  });
  mealsCheckbox.checked = reportShowMeals;
  const mealsToggle = ui.el('label', { className: 'report-meals-toggle' }, [
    mealsCheckbox,
    ui.el('span', { textContent: 'Include meals' }),
  ]);
  toolbar.appendChild(mealsToggle);

  const actions = ui.el('div', { className: 'report-actions' }, [
    ui.el('button', {
      className: 'btn-primary', type: 'button', textContent: 'Print / Save PDF',
      onClick: () => window.print(),
    }),
    ui.el('button', {
      className: 'btn-secondary', type: 'button', textContent: 'Download CSV',
      onClick: () => {
        const csv = buildCSV(readings, targets, store.glucoseTypeLabel);
        downloadBlob(csv, 'glucose-log.csv', 'text/csv;charset=utf-8');
        showToast('CSV downloaded');
      },
    }),
  ]);
  toolbar.appendChild(actions);
  host.appendChild(toolbar);

  // ── Printable document ──
  const doc = ui.el('div', { className: 'report-doc' });

  doc.appendChild(ui.el('div', { className: 'report-head' }, [
    ui.el('h1', { className: 'report-title', textContent: 'Blood Glucose Log' }),
    ui.el('div', { className: 'report-sub', textContent:
      range.days
        ? `${range.from} – ${range.to} · ${range.days} day${range.days === 1 ? '' : 's'}`
        : 'No readings in range' }),
    ui.el('div', { className: 'report-sub', textContent:
      `Targets: fasting < ${targets.fasting}, ${targets.window}hr post-meal < ${targets.postMeal} mg/dL` }),
  ]));

  // Summary band
  doc.appendChild(ui.el('div', { className: 'report-summary' }, [
    reportStat(`${summary.inRangePct}%`, `In range (${summary.inRange}/${summary.total})`),
    reportStat(summary.avgFasting != null ? String(summary.avgFasting) : '—', 'Avg fasting'),
    reportStat(summary.avgPostMeal != null ? String(summary.avgPostMeal) : '—', 'Avg post-meal'),
  ]));

  // Grid
  if (rows.length === 0) {
    doc.appendChild(ui.el('div', { className: 'report-empty', textContent: 'No readings in the selected range.' }));
  } else {
    doc.appendChild(buildGridTable(rows));
    doc.appendChild(ui.el('div', { className: 'report-legend', textContent:
      'Bold = above target. Each cell shows the latest reading for that slot; full detail in the CSV export.' }));
  }

  // Optional meals section
  if (reportShowMeals && rows.length > 0) {
    doc.appendChild(buildMealsSection(rows.map(r => r.dateKey)));
  }

  host.appendChild(doc);
}

function reportStat(value, label) {
  return ui.el('div', { className: 'report-stat' }, [
    ui.el('span', { className: 'report-stat__value', textContent: value }),
    ui.el('span', { className: 'report-stat__label', textContent: label }),
  ]);
}

function buildGridTable(rows) {
  const table = ui.el('table', { className: 'report-grid' });
  const thead = ui.el('thead', {}, [
    ui.el('tr', {}, [
      ui.el('th', { textContent: 'Date' }),
      ...SLOTS.map(s => ui.el('th', { textContent: s.label })),
    ]),
  ]);
  table.appendChild(thead);

  const tbody = ui.el('tbody');
  for (const row of rows) {
    const tr = ui.el('tr', {}, [ui.el('td', { className: 'report-grid__date', textContent: row.dateLabel })]);
    for (const cell of row.cells) {
      if (cell.empty) {
        tr.appendChild(ui.el('td', { className: 'report-grid__cell is-empty', textContent: '·' }));
      } else {
        const td = ui.el('td', { className: `report-grid__cell ${cell.over ? 'is-over' : ''}` });
        td.appendChild(ui.el('span', { className: 'report-grid__val', textContent: String(cell.value) }));
        td.appendChild(ui.el('span', { className: 'report-grid__time', textContent: cell.time }));
        tr.appendChild(td);
      }
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

// Meals companion: carbs per meal per day, for the same dates as the grid.
function buildMealsSection(dateKeys) {
  const wrap = ui.el('div', { className: 'report-meals' });
  wrap.appendChild(ui.el('h2', { className: 'report-meals__title', textContent: 'Meals & carbs' }));

  const table = ui.el('table', { className: 'report-grid report-grid--meals' });
  table.appendChild(ui.el('thead', {}, [
    ui.el('tr', {}, [
      ui.el('th', { textContent: 'Date' }),
      ui.el('th', { textContent: 'Breakfast' }),
      ui.el('th', { textContent: 'Lunch' }),
      ui.el('th', { textContent: 'Dinner' }),
      ui.el('th', { textContent: 'Snacks' }),
    ]),
  ]));

  const tbody = ui.el('tbody');
  let anyCarbs = false;
  for (const k of dateKeys) {
    const d = new Date(k + 'T12:00:00');
    const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const tr = ui.el('tr', {}, [ui.el('td', { className: 'report-grid__date', textContent: label })]);
    for (const mt of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const carbs = store.getMealCarbs(k, mt);
      if (carbs > 0) anyCarbs = true;
      tr.appendChild(ui.el('td', { className: 'report-grid__cell', textContent: carbs > 0 ? `${carbs}g` : '·' }));
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);

  if (!anyCarbs) {
    wrap.appendChild(ui.el('div', { className: 'report-empty', textContent: 'No meals logged for these dates.' }));
  }
  return wrap;
}

// ── Add Food Modal ──

function openAddFoodModal(mealType) {
  stopActiveCamera();
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');

  modalBody.innerHTML = '';

  // If mealType is null (from the global "Log" button), show a meal picker first
  if (!mealType) {
    const mealPickerHead = ui.el('h2', { textContent: 'Log to…' });
    const mealPickerGrid = ui.el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px' });
    for (const mt of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const btn = ui.el('button', {
        className: 'btn-secondary',
        style: 'padding:14px;font-size:15px;font-weight:600;border-radius:14px;',
        textContent: ui.capitalize(mt),
        onClick: () => openAddFoodModal(mt),
      });
      mealPickerGrid.appendChild(btn);
    }
    modalBody.appendChild(mealPickerHead);
    modalBody.appendChild(mealPickerGrid);
    modal.classList.add('open');
    ui.$('#modal-close').onclick = closeModal;
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };
    return;
  }

  // Extract recent foods for this meal type
  const recents = store.getRecentFoodsByMealType(mealType, 20);

  const state = { results: [], loading: false };

  // Multi-select state for recents/favorites — keyed by food name (lowercased) so the same
  // food can't be selected twice across both lists. Value is the food object to add.
  const selected = new Map();
  let multiBar = null; // sticky bottom action bar (created lazily when first item picked)

  function updateMultiBar() {
    const count = selected.size;
    if (count === 0) {
      if (multiBar) { multiBar.remove(); multiBar = null; }
      return;
    }
    if (!multiBar) {
      multiBar = ui.el('div', { className: 'multi-add-bar' });
      modalBody.appendChild(multiBar);
    }
    multiBar.innerHTML = '';
    multiBar.appendChild(ui.el('span', {
      className: 'multi-count',
      textContent: `${count} selected`,
    }));
    multiBar.appendChild(ui.el('button', {
      className: 'btn-secondary',
      textContent: 'Clear',
      onClick: () => {
        selected.clear();
        // Visually uncheck all rows + drop highlight
        modalBody.querySelectorAll('.multi-check').forEach(c => { c.checked = false; });
        modalBody.querySelectorAll('.result-row.is-selected').forEach(r => r.classList.remove('is-selected'));
        updateMultiBar();
      },
    }));
    multiBar.appendChild(ui.el('button', {
      className: 'btn-primary',
      textContent: `Add ${count} to ${ui.capitalize(mealType)}`,
      onClick: () => {
        const items = Array.from(selected.values());
        items.forEach(food => {
          store.addFoodToMeal(currentDate, mealType, { ...food, servings: 1 });
        });
        fb.pushDay(currentDate, store.getDay(currentDate));
        showToast(`Added ${items.length} item${items.length === 1 ? '' : 's'}`);
        closeModal();
        render();
      },
    }));
  }

  function makeMultiCheckbox(food) {
    const key = food.name.toLowerCase();
    return ui.el('input', {
      type: 'checkbox',
      className: 'multi-check',
      onClick: (e) => e.stopPropagation(),
      onChange: (e) => {
        const row = e.target.closest('.result-row');
        if (e.target.checked) {
          selected.set(key, food);
          row?.classList.add('is-selected');
        } else {
          selected.delete(key);
          row?.classList.remove('is-selected');
        }
        updateMultiBar();
      },
    });
  }

  const searchInput = ui.el('input', {
    type: 'text',
    className: 'input-search',
    placeholder: 'Search foods…',
    onFocus: () => {
      // On mobile, keyboard covers input. Scroll search row to top so user can see input + results.
      setTimeout(() => {
        const searchRow = searchInput.closest('.search-row');
        if (searchRow) searchRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100); // wait for keyboard to appear
    },
  });

  const scanBtn = ui.el('button', {
    className: 'btn-scan',
    title: 'Scan barcode',
    onClick: () => openBarcodeScanner(mealType),
  });
  scanBtn.appendChild(ui.svgIcon('i-scan', 20));

  // const analyzeBtn = ui.el('button', { className: 'btn-scan', title: 'Analyze plate with AI', textContent: '📸', onClick: () => openPhotoAnalyzer(mealType) }); // paused

  const resultsList = ui.el('div', { className: 'search-results' });

  let apiSearchToken = 0; // cancels stale API responses when query changes

  const doSearch = debounce((query) => {
    if (query.length < 3) {
      resultsList.innerHTML = '';
      state.results = [];
      return;
    }

    // ── Phase 1: instant local results ──
    const myFoodResults = store.searchMyFoods(query);
    const historyResults = store.searchHistory(query);
    const commonResults = searchCommonFoods(query);

    const seen = new Set(myFoodResults.map(f => normalizeFoodKey(f.name)));
    const historyDeduped = historyResults.filter(f => !seen.has(normalizeFoodKey(f.name)));
    historyDeduped.forEach(f => seen.add(normalizeFoodKey(f.name)));
    const commonDeduped = commonResults.filter(f => !seen.has(normalizeFoodKey(f.name)));
    commonDeduped.forEach(f => seen.add(normalizeFoodKey(f.name)));

    state.results = [...myFoodResults, ...historyDeduped, ...commonDeduped];
    renderResults();
    setTimeout(() => { resultsList.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);

    // ── Phase 2: augment with API results in the background ──
    // Skip API entirely if we already have plenty of local matches
    if (state.results.length >= 8) return;

    const token = ++apiSearchToken;
    // Small indicator that more results may be coming
    const hint = ui.el('div', { className: 'search-hint', textContent: 'Searching online…' });
    resultsList.appendChild(hint);

    searchFoodsFromAPI(query, 15, seen).then(apiResults => {
      if (token !== apiSearchToken) return; // query changed, discard
      hint.remove();
      if (apiResults.length === 0) return;
      state.results = [...state.results, ...apiResults];
      renderResults();
    }).catch(() => {
      if (token === apiSearchToken) hint.remove();
    });
  }, 300);

  searchInput.addEventListener('input', () => doSearch(searchInput.value.trim()));

  function renderResults() {
    resultsList.innerHTML = '';
    const modalContent = ui.$('#modal .modal-content');
    if (state.results.length === 0) {
      resultsList.innerHTML = '<div class="no-results">No results found</div>';
      return;
    }
    for (const food of state.results) {
      const isMyFood = food.source === 'myfoods';
      const label = food.brand ? `${food.name} (${food.brand})` : food.name;
      const nameEl = ui.el('span', { className: 'result-name' });
      nameEl.textContent = label;
      if (isMyFood) {
        const badge = ui.el('span', { className: 'my-food-badge', textContent: 'My Food' });
        nameEl.appendChild(badge);
      }
      const removeBtnSearch = (() => {
        const b = ui.el('button', {
          className: 'btn-icon btn-remove',
          title: 'Remove from My Foods',
          onClick: (e) => {
            e.stopPropagation();
            store.deleteMyFood(food.myFoodId);
            fb.pushMyFoods(store.getMyFoods());
            doSearch.flush ? doSearch.flush() : renderResults();
            state.results = state.results.filter(f => f.myFoodId !== food.myFoodId);
            renderResults();
          },
        });
        b.appendChild(ui.svgIcon('i-close', 14));
        return b;
      })();
      const addBtnSearch = ui.el('button', { className: 'btn-icon' });
      addBtnSearch.appendChild(ui.svgIcon('i-plus', 16));

      const actions = isMyFood
        ? ui.el('div', { className: 'result-actions' }, [removeBtnSearch, addBtnSearch])
        : (() => {
          const b = ui.el('button', { className: 'btn-icon' });
          b.appendChild(ui.svgIcon('i-plus', 16));
          return b;
        })();

      const row = ui.el('div', { className: 'result-row', onClick: () => selectFood(food) }, [
        ui.el('div', { className: 'result-info' }, [
          nameEl,
          ui.el('span', {
            className: 'result-macros',
            textContent: `${food.calories} cal · ${food.protein}p · ${food.carbs}c · ${food.fat}f${ui.formatServing(food) ? `  per ${ui.formatServing(food)}` : ''}`,
          }),
        ]),
        actions,
      ]);
      resultsList.appendChild(row);
    }
  }

  function selectFood(food) {
    showServingPicker(food, mealType);
  }

  // Manual entry section
  const saveToLibraryCheckbox = ui.el('input', { type: 'checkbox', id: 'save-to-library' });
  const manualSection = ui.el('div', { className: 'manual-entry' }, [
    ui.el('div', { className: 'divider', textContent: '— or add manually —' }),
    ui.el('input', { type: 'text', className: 'input-manual', placeholder: 'Food name', dataset: { field: 'name' } }),
    ui.el('div', { className: 'manual-row' }, [
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Cal', dataset: { field: 'calories' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Protein', dataset: { field: 'protein' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Carbs', dataset: { field: 'carbs' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Fat', dataset: { field: 'fat' } }),
    ]),
    ui.el('label', { className: 'save-to-library-label' }, [
      saveToLibraryCheckbox,
      ui.el('span', { textContent: 'Save to My Foods library' }),
    ]),
    ui.el('button', {
      className: 'btn-primary',
      textContent: 'Add',
      onClick: () => {
        const fields = {};
        ui.$$('.input-manual', modalBody).forEach(input => {
          const val = input.value.trim();
          fields[input.dataset.field] = input.type === 'number' ? (parseFloat(val) || 0) : val;
        });
        if (!fields.name) {
          showToast('Please enter a food name');
          return;
        }
        const food = { ...fields, servingSize: '', servingUnit: '', servings: 1, source: 'manual' };
        if (saveToLibraryCheckbox.checked) {
          store.saveMyFood(food);
          fb.pushMyFoods(store.getMyFoods());
        }
        store.addFoodToMeal(currentDate, mealType, food);
        fb.pushDay(currentDate, store.getDay(currentDate));
        closeModal();
        render();
      },
    }),
  ]);

  // Recents section — foods previously logged in this meal type, most recent first
  const recentsSection = recents.length > 0
    ? (() => {
        const section = ui.el('div', { className: 'recents-section' });
        section.appendChild(ui.el('div', { className: 'divider', textContent: '— recent —' }));

        let showingMore = false;

        function renderRecents() {
          const items = section.querySelectorAll('.result-row');
          items.forEach((item, idx) => {
            item.style.display = (idx < 5 || showingMore) ? 'flex' : 'none';
          });

          let moreBtn = section.querySelector('.show-more-recents');
          if (recents.length > 5) {
            if (!moreBtn) {
              moreBtn = ui.el('button', {
                className: 'show-more-recents',
                textContent: `Show ${recents.length - 5} more`,
                onClick: () => {
                  showingMore = !showingMore;
                  moreBtn.textContent = showingMore ? 'Show less' : `Show ${recents.length - 5} more`;
                  renderRecents();
                },
              });
              section.appendChild(moreBtn);
            }
          }
        }

        recents.forEach(food => {
          const checkbox = makeMultiCheckbox(food);
          section.appendChild(
            ui.el('div', { className: 'result-row', onClick: () => showServingPicker(food, mealType) }, [
              checkbox,
              ui.el('div', { className: 'result-info' }, [
                ui.el('span', { className: 'result-name', textContent: food.name }),
                ui.el('span', {
                  className: 'result-macros',
                  textContent: `${food.calories} cal · ${food.protein}p · ${food.carbs}c · ${food.fat}f`,
                }),
              ]),
              ui.el('div', { className: 'fav-actions' }, [
                (() => {
                  const b = ui.el('button', {
                    className: 'btn-icon btn-remove',
                    title: "Don't show this again",
                    onClick: (e) => {
                      e.stopPropagation();
                      store.removeRecentFood(mealType, food.name);
                      openAddFoodModal(mealType);
                    },
                  });
                  b.appendChild(ui.svgIcon('i-close', 14));
                  return b;
                })(),
              ]),
            ])
          );
        });

        renderRecents();
        return section;
      })()
    : null;

  // Favorites section — only show favorites tagged to this meal type (or untagged legacy ones)
  const favs = store.getFavorites().filter(f => !f.mealType || f.mealType === mealType);
  const favsSection = favs.length > 0
    ? ui.el('div', { className: 'favorites-section' }, [
        ui.el('div', { className: 'divider', textContent: '— favorites —' }),
        ...favs.map(fav => {
          const checkbox = makeMultiCheckbox(fav);
          return ui.el('div', { className: 'result-row', onClick: () => showServingPicker(fav, mealType) }, [
            checkbox,
            ui.el('div', { className: 'result-info' }, [
              ui.el('span', { className: 'result-name', textContent: fav.name }),
              ui.el('span', {
                className: 'result-macros',
                textContent: `${fav.calories} cal · ${fav.protein}p · ${fav.carbs}c · ${fav.fat}f`,
              }),
            ]),
            ui.el('div', { className: 'fav-actions' }, [
              (() => {
                const b = ui.el('button', {
                  className: 'btn-icon btn-remove',
                  title: "Remove favorite and don't show again",
                  onClick: (e) => {
                    e.stopPropagation();
                    store.removeFavorite(fav.favId);
                    // Also suppress from recents in this meal type so the food doesn't pop
                    // back tomorrow as a "recent" — matches the user's expectation that X means gone.
                    store.removeRecentFood(mealType, fav.name);
                    fb.pushFavorites(store.getFavorites());
                    openAddFoodModal(mealType);
                  },
                });
                b.appendChild(ui.svgIcon('i-close', 14));
                return b;
              })(),
            ]),
          ]);
        }),
      ])
    : null;

  // Assemble modal
  modalBody.appendChild(ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` }));
  // Search row first (sticky), then results immediately below for better UX
  modalBody.appendChild(ui.el('div', { className: 'search-row' }, [searchInput, scanBtn]));
  modalBody.appendChild(resultsList);
  // Recents/favorites/manual below, only shown when search is empty
  if (recentsSection) modalBody.appendChild(recentsSection);
  if (favsSection) modalBody.appendChild(favsSection);
  modalBody.appendChild(manualSection);

  modal.classList.add('open');

  // Close handlers
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

function closeModal() {
  stopActiveCamera();
  ui.$('#modal').classList.remove('open');
}

function stopActiveCamera() {
  if (activeScanTimer) {
    clearInterval(activeScanTimer);
    activeScanTimer = null;
  }
  if (activeScanVideo) {
    activeScanVideo.pause();
    activeScanVideo.srcObject = null;
    activeScanVideo = null;
  }
  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach(t => t.stop());
    activeCameraStream = null;
  }
}

// ── Food Details Modal (edit quantity and view nutrition) ──

function openFoodDetailsModal(mealType, food) {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  const goals = store.getGoals();

  modalBody.innerHTML = '';

  const foodModal = ui.renderFoodModal(food, goals, {
    onSave: (newServings, nutritionEdits) => {
      if (nutritionEdits) {
        const perServing = (val) => (parseFloat(newServings) || 1) > 0
          ? val / (parseFloat(newServings) || 1)
          : 0;
        const updates = {
          servings: newServings,
          calories: perServing(nutritionEdits.calories),
          protein: perServing(nutritionEdits.protein),
          carbs: perServing(nutritionEdits.carbs),
          fat: perServing(nutritionEdits.fat),
        };
        if (nutritionEdits.addedSugars !== undefined) {
          updates.addedSugars = perServing(nutritionEdits.addedSugars);
        }
        store.updateFoodInMeal(currentDate, mealType, food.id, updates);
        if (nutritionEdits.saveToMyFoods) {
          const existing = store.getMyFoods().find(
            f => f.name && f.name.toLowerCase() === food.name.toLowerCase()
          );
          if (existing) store.deleteMyFood(existing.myFoodId);
          store.saveMyFood({ ...food, ...updates });
          fb.pushMyFoods(store.getMyFoods());
          showToast('Saved to My Foods');
        }
      } else {
        store.updateFoodQuantity(currentDate, mealType, food.id, newServings);
      }
      fb.pushDay(currentDate, store.getDay(currentDate));
      closeModal();
      render();
    },
    onDelete: () => {
      store.removeFoodFromMeal(currentDate, mealType, food.id);
      fb.pushDay(currentDate, store.getDay(currentDate));
      closeModal();
      render();
    },
  });

  modalBody.appendChild(foodModal);
  modal.classList.add('open');

  // Close handlers
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

// ── Serving Picker (shared by text search and barcode scanner) ──

function showServingPicker(food, mealType) {
  // If no meal type yet (from action-row scan/log), redirect to picker then come back
  if (!mealType) {
    const modalBody = ui.$('#modal-body');
    modalBody.innerHTML = '';
    const modal = ui.$('#modal');
    modalBody.appendChild(ui.el('h2', { textContent: 'Add to…' }));
    const grid = ui.el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px' });
    for (const mt of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const btn = ui.el('button', {
        className: 'btn-secondary',
        style: 'padding:14px;font-size:15px;font-weight:600;border-radius:14px;',
        textContent: ui.capitalize(mt),
        onClick: () => showServingPicker(food, mt),
      });
      grid.appendChild(btn);
    }
    modalBody.appendChild(grid);
    modal.classList.add('open');
    ui.$('#modal-close').onclick = closeModal;
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };
    return;
  }

  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  let servings = 1;

  const preview = ui.el('div', { className: 'serving-preview' });

  function updatePreview() {
    const cals = Math.round(food.calories * servings);
    const p = Math.round(food.protein * servings);
    const c = Math.round(food.carbs * servings);
    const f = Math.round(food.fat * servings);
    preview.textContent = '';
    preview.appendChild(ui.el('strong', { textContent: `${cals} cal` }));
    preview.appendChild(document.createTextNode(` · ${p}p · ${c}c · ${f}f`));
  }

  const servingInput = ui.el('input', {
    type: 'number',
    className: 'input-servings',
    value: '1',
    min: '0.25',
    step: '0.25',
    onInput: (e) => {
      servings = parseFloat(e.target.value) || 1;
      updatePreview();
    },
  });

  updatePreview();

  const label = food.brand ? `${food.name} (${food.brand})` : food.name;
  modalBody.appendChild(ui.el('div', { className: 'serving-picker' }, [
    ui.el('h3', { textContent: label }),
    ui.el('div', { className: 'serving-size-info', textContent: `Serving: ${ui.formatServing(food) || '—'}` }),
    ui.el('div', { className: 'serving-input-row' }, [
      ui.el('label', { textContent: 'Servings:' }),
      servingInput,
    ]),
    preview,
    ui.el('div', { className: 'serving-actions' }, [
      ui.el('button', {
        className: 'btn-secondary',
        textContent: 'Back',
        onClick: () => openAddFoodModal(mealType),
      }),
      ui.el('button', {
        className: 'btn-primary',
        textContent: 'Add',
        onClick: () => {
          store.addFoodToMeal(currentDate, mealType, { ...food, servings });
          fb.pushDay(currentDate, store.getDay(currentDate));
          render();
          openAddFoodModal(mealType);
        },
      }),
    ]),
  ]));
}

// ── Barcode Scanner ──

async function openBarcodeScanner(mealType) {
  stopActiveCamera();
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';

  const scannerTitle = mealType ? `Scan for ${ui.capitalize(mealType)}` : 'Scan Barcode';
  modalBody.appendChild(ui.el('h2', { textContent: scannerTitle }));

  const statusEl = ui.el('div', { className: 'scanner-status', textContent: 'Starting camera…' });
  const video = document.createElement('video');
  video.setAttribute('autoplay', '');
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');  // required on iOS
  video.className = 'scanner-video';
  activeScanVideo = video;

  const container = ui.el('div', { className: 'scanner-container' }, [
    video,
    ui.el('div', { className: 'scanner-viewfinder' }),
    statusEl,
  ]);
  modalBody.appendChild(container);
  modalBody.appendChild(ui.el('button', {
    className: 'btn-secondary scanner-back',
    textContent: '← Search instead',
    onClick: () => { stopActiveCamera(); openAddFoodModal(mealType); },
  }));

  // Load BarcodeDetector polyfill on first use if not natively available
  if (!('BarcodeDetector' in window)) {
    try {
      await import('https://cdn.jsdelivr.net/npm/barcode-detector@3/dist/es/polyfill.min.js');
    } catch {
      statusEl.textContent = 'Barcode scanning not supported on this browser.';
      return;
    }
  }

  let detector;
  try {
    detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
  } catch {
    statusEl.textContent = 'Barcode scanning not supported on this device.';
    return;
  }

  // Request rear camera
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
    });
    activeCameraStream = stream;
    video.srcObject = stream;
    await video.play().catch(() => {}); // autoplay may already be playing

    statusEl.textContent = 'Point camera at barcode';
    statusEl.className = 'scanner-status scanning';

    // Poll every 250ms — gives CPU a break vs rAF
    activeScanTimer = setInterval(async () => {
      if (!activeCameraStream || video.readyState < 2) return;
      try {
        const barcodes = await detector.detect(video);
        if (!barcodes.length) return;

        const code = barcodes[0].rawValue;
        clearInterval(activeScanTimer);
        activeScanTimer = null;
        if (navigator.vibrate) navigator.vibrate(60);

        statusEl.textContent = `Found ${code} — looking up…`;
        statusEl.className = 'scanner-status found';

        const food = await lookupBarcode(code);
        stopActiveCamera();

        if (food) {
          showServingPicker(food, mealType);
        } else {
          statusEl.textContent = `Barcode ${code} not found in database.`;
          statusEl.className = 'scanner-status error';
          // Let user fall back to manual search
          modalBody.appendChild(ui.el('button', {
            className: 'btn-primary',
            textContent: 'Search manually',
            onClick: () => openAddFoodModal(mealType),
            style: 'margin-top:12px',
          }));
        }
      } catch { /* frame not ready */ }
    }, 250);

  } catch (err) {
    const denied = err.name === 'NotAllowedError';
    statusEl.textContent = denied
      ? 'Camera access denied — please allow camera in your device settings.'
      : `Camera unavailable: ${err.message}`;
    statusEl.className = 'scanner-status error';
  }
}

// ── Photo Analyzer ──

function openPhotoAnalyzer(mealType) {
  const key = localStorage.getItem('mt_openai_key');
  if (!key) {
    showToast('Add your OpenAI key in Goals → AI Food Analysis ✨');
    return;
  }

  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  modalBody.appendChild(ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` }));

  const statusEl = ui.el('div', { className: 'analyze-status', textContent: 'Opening camera…' });
  modalBody.appendChild(ui.el('div', { className: 'analyze-loading' }, [
    ui.el('div', { className: 'analyze-spinner' }),
    statusEl,
  ]));
  modalBody.appendChild(ui.el('button', {
    className: 'btn-secondary scanner-back',
    textContent: '← Search instead',
    onClick: () => openAddFoodModal(mealType),
  }));

  // Hidden file input — no `capture` so user can choose camera or library
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.style.display = 'none';
  document.body.appendChild(fileInput);

  fileInput.onchange = async () => {
    document.body.removeChild(fileInput);
    const file = fileInput.files[0];
    if (!file) { openAddFoodModal(mealType); return; }

    statusEl.textContent = 'Analyzing your photo…';

    try {
      const foods = await analyzePhoto(file);
      showAnalyzeResults(foods, mealType);
    } catch (err) {
      if (err.code === 'no_key' || err.code === 'auth_error') {
        showToast(err.code === 'auth_error' ? 'Invalid API key — check Goals → AI Food Analysis' : 'API key missing');
        openAddFoodModal(mealType);
      } else {
        modalBody.innerHTML = '';
        modalBody.appendChild(ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` }));
        modalBody.appendChild(ui.el('p', { className: 'analyze-error', textContent: `Analysis failed: ${err.message}` }));
        modalBody.appendChild(ui.el('div', { className: 'serving-actions', style: 'margin-top:16px' }, [
          ui.el('button', { className: 'btn-secondary', textContent: '← Try again', onClick: () => openPhotoAnalyzer(mealType) }),
          ui.el('button', { className: 'btn-primary',   textContent: 'Search instead', onClick: () => openAddFoodModal(mealType) }),
        ]));
      }
    }
  };

  // Slight delay so the modal UI paints before the system sheet appears
  setTimeout(() => fileInput.click(), 80);
}

function showAnalyzeResults(foods, mealType) {
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  modalBody.appendChild(ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` }));
  modalBody.appendChild(ui.el('p', {
    className: 'analyze-caption',
    textContent: `Found ${foods.length} item${foods.length === 1 ? '' : 's'} — adjust servings and confirm:`,
  }));

  // Per-item state: checked + servings multiplier
  const states = foods.map(() => ({ checked: true, servings: 1 }));

  const rows = foods.map((food, i) => {
    const macroEl = ui.el('span', { className: 'analyze-item-macros' });

    function refreshMacros() {
      const s = states[i].servings;
      macroEl.textContent = `${Math.round(food.calories * s)} cal · ${Math.round(food.protein * s)}p · ${Math.round(food.carbs * s)}c · ${Math.round(food.fat * s)}f`;
    }
    refreshMacros();

    const checkbox = ui.el('input', {
      type: 'checkbox',
      className: 'analyze-item-check',
      checked: true,
      onChange: (e) => {
        states[i].checked = e.target.checked;
        row.classList.toggle('unchecked', !e.target.checked);
      },
    });

    const servingsInput = ui.el('input', {
      type: 'number',
      className: 'analyze-item-servings',
      value: '1',
      min: '0.25',
      step: '0.25',
      onInput: (e) => {
        states[i].servings = parseFloat(e.target.value) || 1;
        refreshMacros();
      },
    });

    const row = ui.el('div', { className: 'analyze-item' }, [
      checkbox,
      ui.el('div', { className: 'analyze-item-info' }, [
        ui.el('span', { className: 'analyze-item-name', textContent: food.name }),
        ui.el('span', { className: 'analyze-item-portion', textContent: `est. ${food.servingSize} ${food.servingUnit}` }),
        macroEl,
      ]),
      ui.el('div', { className: 'analyze-item-qty' }, [
        ui.el('span', { className: 'analyze-qty-label', textContent: '×' }),
        servingsInput,
      ]),
    ]);
    return row;
  });

  modalBody.appendChild(ui.el('div', { className: 'analyze-results' }, rows));
  modalBody.appendChild(ui.el('div', { className: 'serving-actions', style: 'margin-top:16px' }, [
    ui.el('button', {
      className: 'btn-secondary',
      textContent: '← Try again',
      onClick: () => openPhotoAnalyzer(mealType),
    }),
    ui.el('button', {
      className: 'btn-primary',
      textContent: 'Add selected',
      onClick: () => {
        const toAdd = foods.filter((_, i) => states[i].checked);
        if (!toAdd.length) { showToast('No items selected'); return; }
        foods.forEach((food, i) => {
          if (!states[i].checked) return;
          store.addFoodToMeal(currentDate, mealType, { ...food, servings: states[i].servings });
        });
        fb.pushDay(currentDate, store.getDay(currentDate));
        closeModal();
        render();
        showToast(`Added ${toAdd.length} item${toAdd.length === 1 ? '' : 's'}`);
      },
    }),
  ]));
}

// ── Toast ──

function showToast(msg) {
  const toast = ui.$('#toast');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
}

// Quick green-border flash on a field after autosave — quieter than a toast for every blur.
function flashSaved(el) {
  if (!el || !el.classList) return;
  el.classList.add('saved');
  setTimeout(() => el.classList.remove('saved'), 800);
}
