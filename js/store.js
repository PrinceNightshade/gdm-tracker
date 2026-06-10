// store.js — localStorage data layer
import { shiftDate, todayStr } from './ui.js';
import { getCommonFood } from './api.js';

const KEYS = {
  days: 'mt_days',
  goals: 'mt_goals',
  favorites: 'mt_favorites',
  myFoods: 'mt_myfoods',
  glucose: 'mt_glucose',
  profile: 'mt_profile',
  hiddenRecents: 'mt_hidden_recents',
};

// Carb-first defaults for gestational diabetes. Carbs is the hero metric;
// calories are kept (for context) but demoted. Per-meal carb budgets follow
// common GDM guidance (lower breakfast due to morning insulin resistance).
// Glucose targets are doctor-set — these are common defaults, overridable on Goals.
export const DEFAULT_GOALS = {
  // Carbs (g) — the hero metric. Per her OB: 30 g per main meal, 15 g snacks.
  // (Textbook GDM often runs breakfast lower for AM insulin resistance, but the
  // doctor's prescription wins — these are her numbers.) All overridable on Goals.
  carbs: 175,             // daily total (GDM floor is ~175 g/day)
  carbsBreakfast: 30,
  carbsLunch: 30,
  carbsDinner: 30,
  carbsSnack: 15,         // the "snacks" bucket aggregates all snacks
  // Secondary macros (g)
  protein: 90,
  fat: 70,
  addedSugars: 25,
  // Context only — not a weight-loss target (weight loss is contraindicated)
  calories: 2200,
  // Glucose targets (mg/dL) — set by her OB, override on the Goals page
  glucoseFasting: 95,     // fasting / pre-meal target (<95 common)
  glucosePostMeal: 140,   // post-meal target; 140 pairs with the 1hr window
  postMealWindow: 1,      // hours after a meal she tests: 1 or 2
};

// Per-meal carb budget for a given meal type (null if unset).
const MEAL_CARB_KEYS = {
  breakfast: 'carbsBreakfast',
  lunch: 'carbsLunch',
  dinner: 'carbsDinner',
  snacks: 'carbsSnack',
};

export function getMealCarbTarget(mealType) {
  const g = getGoals();
  const key = MEAL_CARB_KEYS[mealType];
  return key && g[key] != null ? g[key] : null;
}

// Glucose targets bundle (always returns sane defaults merged over saved goals).
export function getGlucoseTargets() {
  const g = getGoals();
  return {
    fasting: g.glucoseFasting ?? DEFAULT_GOALS.glucoseFasting,
    postMeal: g.glucosePostMeal ?? DEFAULT_GOALS.glucosePostMeal,
    window: g.postMealWindow ?? DEFAULT_GOALS.postMealWindow,
  };
}

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (e) {
    if (e.name === 'QuotaExceededError') {
      console.warn('localStorage quota exceeded — consider pruning old data');
    } else {
      console.warn('localStorage write failed:', e);
    }
  }
}

// ── Profile ──

export function getProfile() {
  return read(KEYS.profile) || { sex: null, birthYear: null, heightFt: null, heightIn: null, activityLevel: 'sedentary' };
}

export function getAge() {
  const profile = getProfile();
  if (!profile.birthYear) return null;
  return new Date().getFullYear() - profile.birthYear;
}

export function isUnderage() {
  const age = getAge();
  return age !== null && age < 20;
}

export function saveProfile(profile) {
  write(KEYS.profile, profile);
}

// ── Goals ──

export function getGoals() {
  return read(KEYS.goals) || { ...DEFAULT_GOALS };
}

export function saveGoals(goals) {
  write(KEYS.goals, goals);
}

// ── Days / Meals ──

function getAllDays() {
  return read(KEYS.days) || {};
}

function saveAllDays(days) {
  write(KEYS.days, days);
}

export function getDay(dateStr) {
  const days = getAllDays();
  return days[dateStr] || {
    meals: { breakfast: [], lunch: [], dinner: [], snacks: [] },
  };
}

export function saveDay(dateStr, dayData) {
  const days = getAllDays();
  days[dateStr] = dayData;
  saveAllDays(days);
}

export function getWater(dateStr) {
  return getDay(dateStr).water || 0;
}

export function addGlass(dateStr) {
  const day = getDay(dateStr);
  day.water = (day.water || 0) + 1;
  saveDay(dateStr, day);
}

export function setWater(dateStr, count) {
  const day = getDay(dateStr);
  day.water = Math.max(0, count | 0);
  saveDay(dateStr, day);
}

export function addFoodToMeal(dateStr, mealType, food) {
  const day = getDay(dateStr);
  day.meals[mealType].push({
    ...food,
    id: food.id || crypto.randomUUID(),
  });
  saveDay(dateStr, day);
}

export function removeFoodFromMeal(dateStr, mealType, foodId) {
  const day = getDay(dateStr);
  day.meals[mealType] = day.meals[mealType].filter(f => f.id !== foodId);
  saveDay(dateStr, day);
}

export function updateFoodInMeal(dateStr, mealType, foodId, updates) {
  const day = getDay(dateStr);
  const idx = day.meals[mealType].findIndex(f => f.id === foodId);
  if (idx !== -1) {
    day.meals[mealType][idx] = { ...day.meals[mealType][idx], ...updates };
  }
  saveDay(dateStr, day);
}

export function updateFoodQuantity(dateStr, mealType, foodId, newServings) {
  updateFoodInMeal(dateStr, mealType, foodId, { servings: newServings });
}

// ── Favorites ──

export function getFavorites() {
  return read(KEYS.favorites) || [];
}

export function addFavorite(food) {
  const favs = getFavorites();
  // Don't add if already in favorites by name
  if (favs.some(f => f.name === food.name)) return;
  const fav = { ...food };
  delete fav.id;
  fav.favId = crypto.randomUUID();
  favs.push(fav);
  write(KEYS.favorites, favs);
}

export function removeFavorite(favId) {
  // Remove by favId, but also clean up any name-duplicates that crept in
  const name = getFavorites().find(f => f.favId === favId)?.name;
  const favs = getFavorites().filter(f => f.favId !== favId && f.name !== name);
  write(KEYS.favorites, favs);
}

export function replaceFavorites(items) {
  // Deduplicate by name when loading from cloud
  const seen = new Set();
  const deduped = (items || []).filter(f => {
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
  write(KEYS.favorites, deduped);
}

// ── My Foods (custom food library) ──

export function getMyFoods() {
  return read(KEYS.myFoods) || [];
}

export function saveMyFood(food) {
  const foods = getMyFoods();
  const entry = { ...food, myFoodId: crypto.randomUUID(), source: 'myfoods' };
  delete entry.id;
  foods.push(entry);
  write(KEYS.myFoods, foods);
  return entry;
}

export function deleteMyFood(myFoodId) {
  write(KEYS.myFoods, getMyFoods().filter(f => f.myFoodId !== myFoodId));
}

export function replaceMyFoods(items) {
  write(KEYS.myFoods, items);
}

export function searchMyFoods(query) {
  const q = query.toLowerCase();
  return getMyFoods().filter(f => f.name && f.name.toLowerCase().includes(q));
}

// ── Glucose ──
//
// Readings are timestamped events (multiple per day), not a single daily
// value. Stored as a flat array sorted by timestamp; `ts` (epoch ms) is the
// source of truth for both date and time, which keeps Phase 3 meal-pairing a
// simple timestamp comparison. `type` selects which target applies:
//   'fasting' → glucoseFasting; any post-meal type → glucosePostMeal.
export const GLUCOSE_TYPES = ['fasting', 'breakfast', 'lunch', 'dinner', 'snack'];

const GLUCOSE_TYPE_LABELS = {
  fasting: 'Fasting',
  breakfast: 'After breakfast',
  lunch: 'After lunch',
  dinner: 'After dinner',
  snack: 'After snack',
};

export function glucoseTypeLabel(type) {
  return GLUCOSE_TYPE_LABELS[type] || type;
}

function getAllGlucose() {
  const arr = read(KEYS.glucose);
  return Array.isArray(arr) ? arr : [];
}

function saveAllGlucose(arr) {
  // Keep sorted oldest→newest so date filtering and pairing are predictable.
  arr.sort((a, b) => a.ts - b.ts);
  write(KEYS.glucose, arr);
}

export function getGlucoseReadings() {
  return getAllGlucose();
}

export function addGlucoseReading({ value, type, ts, note }) {
  const arr = getAllGlucose();
  const reading = {
    id: crypto.randomUUID(),
    value: Math.round(parseFloat(value)),
    type: GLUCOSE_TYPES.includes(type) ? type : 'fasting',
    ts: ts || Date.now(),
    note: note || '',
  };
  arr.push(reading);
  saveAllGlucose(arr);
  return reading;
}

export function removeGlucoseReading(id) {
  saveAllGlucose(getAllGlucose().filter(r => r.id !== id));
}

// Replace all readings with cloud data (handles deletions properly).
export function replaceGlucoseReadings(items) {
  const normalized = (items || [])
    .filter(r => r && r.id && typeof r.value === 'number' && r.ts)
    .map(r => ({ ...r, type: GLUCOSE_TYPES.includes(r.type) ? r.type : 'fasting' }));
  saveAllGlucose(normalized);
}

// Local YYYY-MM-DD for a timestamp (matches todayStr()/saveDay() date keys).
function dateKeyForTs(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getGlucoseForDate(dateStr) {
  return getAllGlucose().filter(r => dateKeyForTs(r.ts) === dateStr);
}

// A reading is "in range" if it's strictly under the applicable target
// (the UI prints strict targets like "fasting < 95"; a reading exactly at
// the limit is flagged as above target — the conservative direction).
export function isGlucoseInRange(reading) {
  const t = getGlucoseTargets();
  const target = reading.type === 'fasting' ? t.fasting : t.postMeal;
  return reading.value < target;
}

// Stats over the last N days (default 7): in-range tally + averages by class.
export function getGlucoseStats(days = 7) {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const recent = getAllGlucose().filter(r => r.ts >= cutoff);
  if (recent.length === 0) return null;

  const inRange = recent.filter(isGlucoseInRange).length;
  const fasting = recent.filter(r => r.type === 'fasting');
  const postMeal = recent.filter(r => r.type !== 'fasting');
  const avg = list => list.length
    ? Math.round(list.reduce((s, r) => s + r.value, 0) / list.length)
    : null;

  return {
    count: recent.length,
    inRange,
    inRangePct: Math.round((inRange / recent.length) * 100),
    avgFasting: avg(fasting),
    avgPostMeal: avg(postMeal),
    days,
  };
}

// Map a meal section type to its glucose reading type ('snacks' → 'snack';
// the meals bucket is plural, the glucose type is singular).
export function mealTypeToGlucoseType(mealType) {
  return mealType === 'snacks' ? 'snack' : mealType;
}

// The post-meal reading paired to a meal on a given day: the latest reading
// that day whose type matches the meal. Phase 3 pairing is intentionally simple
// (match on type + date); the stored timestamps allow tighter time-window
// pairing later without a data migration.
export function getReadingForMeal(dateStr, mealType) {
  const gtype = mealTypeToGlucoseType(mealType);
  const matches = getGlucoseForDate(dateStr).filter(r => r.type === gtype);
  if (matches.length === 0) return null;
  return matches.reduce((a, b) => (b.ts > a.ts ? b : a));
}

// Average glucose + in-range rate per post-meal type over the last N days.
// This is the core of the "which meals spike me" insight. Returns only types
// that have at least one reading, each with its sample size.
export function getGlucoseByMealType(days = 14) {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const recent = getAllGlucose().filter(r => r.ts >= cutoff && r.type !== 'fasting');
  const byType = {};
  for (const t of GLUCOSE_TYPES.filter(x => x !== 'fasting')) {
    byType[t] = { type: t, values: [], inRange: 0 };
  }
  for (const r of recent) {
    if (!byType[r.type]) continue;
    byType[r.type].values.push(r.value);
    if (isGlucoseInRange(r)) byType[r.type].inRange++;
  }
  return Object.values(byType)
    .filter(b => b.values.length > 0)
    .map(b => ({
      type: b.type,
      count: b.values.length,
      inRange: b.inRange,
      avg: Math.round(b.values.reduce((s, v) => s + v, 0) / b.values.length),
    }));
}

// Suggest the likely reading type from the time of day, so the common case is
// one tap. She can always override. Hours align with the app's meal times
// (breakfast 07:00, lunch 12:30, dinner 18:30) plus a 1–2hr post-meal offset.
export function suggestGlucoseType(ts = Date.now()) {
  const h = new Date(ts).getHours();
  if (h < 9) return 'fasting';        // first reading of the day
  if (h < 11) return 'breakfast';     // ~1–2hr after breakfast
  if (h < 15) return 'lunch';         // ~1–2hr after lunch
  if (h < 18) return 'snack';         // afternoon snack window
  if (h < 22) return 'dinner';        // ~1–2hr after dinner
  return 'snack';                     // late evening
}

// ── History Search ──

export function searchHistory(query) {
  const q = query.toLowerCase();
  const days = getAllDays();
  const seen = new Set();
  const results = [];

  // Walk days newest-first
  const sortedDates = Object.keys(days).sort().reverse();
  for (const date of sortedDates) {
    const day = days[date];
    for (const mealType of Object.keys(day.meals || {})) {
      for (const food of day.meals[mealType]) {
        if (!food.name) continue;
        const key = food.name.toLowerCase();
        if (!key.includes(q)) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({ ...food, source: food.source || 'history' });
      }
    }
  }
  return results;
}

// Get the blocklist of foods hidden from recents
function getHiddenRecents() {
  return read(KEYS.hiddenRecents) || {};
}

// Add a food to the hidden recents blocklist (prevents it from appearing in recents)
export function hideRecentFood(mealType, foodName) {
  const hidden = getHiddenRecents();
  if (!hidden[mealType]) hidden[mealType] = new Set();
  if (typeof hidden[mealType] === 'object' && !Array.isArray(hidden[mealType]) && !(hidden[mealType] instanceof Set)) {
    // Convert from serialized array back to Set
    hidden[mealType] = new Set(hidden[mealType]);
  } else if (Array.isArray(hidden[mealType])) {
    hidden[mealType] = new Set(hidden[mealType]);
  } else if (!(hidden[mealType] instanceof Set)) {
    hidden[mealType] = new Set();
  }
  hidden[mealType].add(foodName.toLowerCase());
  // Convert Sets to arrays for JSON serialization
  const serialized = {};
  for (const [type, names] of Object.entries(hidden)) {
    serialized[type] = Array.from(names);
  }
  write(KEYS.hiddenRecents, serialized);
}

export function getRecentFoodsByMealType(mealType, limit = 20) {
  const days = getAllDays();
  const seen = new Set();
  const hidden = getHiddenRecents();
  const hiddenNames = new Set((hidden[mealType] || []).map(n => n.toLowerCase()));
  const results = [];

  // Walk days newest-first
  const sortedDates = Object.keys(days).sort().reverse();
  for (const date of sortedDates) {
    if (results.length >= limit) break;
    const day = days[date];
    const meals = day.meals || {};
    const mealsInType = meals[mealType] || [];

    for (const food of mealsInType) {
      if (!food.name) continue;
      const key = food.name.toLowerCase();
      if (seen.has(key)) continue;
      if (hiddenNames.has(key)) continue;  // Skip blocklisted foods
      seen.add(key);
      results.push({ ...food, source: food.source || 'history' });
      if (results.length >= limit) break;
    }
  }
  return results;
}

// Hide a food from recents without deleting historical data
// NOTE: This uses a blocklist, so historical meal data is preserved
export function removeRecentFood(mealType, foodName) {
  hideRecentFood(mealType, foodName);
}

// Hide a food across ALL meal types (used when dismissing a favorite — the user
// doesn't want to see this food re-appear as a recent in the same meal type either).
export function hideFromAllRecents(foodName) {
  for (const mealType of ['breakfast', 'lunch', 'dinner', 'snacks']) {
    hideRecentFood(mealType, foodName);
  }
}

// Carb total for a single meal type on a given day (enriched from COMMON_FOODS).
export function getMealCarbs(dateStr, mealType) {
  const day = getDay(dateStr);
  let carbs = 0;
  for (const food of day.meals[mealType] || []) {
    const commonFood = getCommonFood(food.name);
    const enriched = commonFood ? { ...commonFood, ...food } : food;
    carbs += (enriched.carbs || 0) * (enriched.servings || 1);
  }
  return Math.round(carbs);
}

// ── Daily Totals ──

export function getDayTotals(dateStr) {
  const day = getDay(dateStr);
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0, addedSugars: 0 };
  for (const mealType of Object.keys(day.meals)) {
    for (const food of day.meals[mealType]) {
      // Enrich food with latest COMMON_FOODS data (fills in missing fields like addedSugars)
      const commonFood = getCommonFood(food.name);
      const enriched = commonFood ? { ...commonFood, ...food } : food;

      const mult = enriched.servings || 1;
      totals.calories += (enriched.calories || 0) * mult;
      totals.protein += (enriched.protein || 0) * mult;
      totals.carbs += (enriched.carbs || 0) * mult;
      totals.fat += (enriched.fat || 0) * mult;
      totals.addedSugars += (enriched.addedSugars || 0) * mult;
    }
  }
  totals.calories = Math.round(totals.calories);
  totals.protein = Math.round(totals.protein);
  totals.carbs = Math.round(totals.carbs);
  totals.fat = Math.round(totals.fat);
  totals.addedSugars = Math.round(totals.addedSugars);
  return totals;
}

// ── Multi-day Analytics ──

export function getLast7Days(fromDate = null) {
  if (fromDate === null || fromDate === undefined) {
    fromDate = todayStr();
  }
  const days = [];
  for (let i = 0; i < 7; i++) {
    days.unshift(shiftDate(fromDate, -i));
  }
  return days;
}

export function getTotalsForRange(startDate, endDate) {
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0, addedSugars: 0 };

  // Iterate through all dates between startDate and endDate
  const current = new Date(startDate + 'T12:00:00');
  const end = new Date(endDate + 'T12:00:00');

  while (current <= end) {
    const y = current.getFullYear();
    const m = String(current.getMonth() + 1).padStart(2, '0');
    const day = String(current.getDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${day}`;

    const dayTotals = getDayTotals(dateStr);
    totals.calories += dayTotals.calories;
    totals.protein += dayTotals.protein;
    totals.carbs += dayTotals.carbs;
    totals.fat += dayTotals.fat;
    totals.addedSugars += dayTotals.addedSugars;

    current.setDate(current.getDate() + 1);
  }

  return totals;
}

export function getFoodsForRange(startDate, endDate) {
  const foods = [];

  // Iterate through all dates between startDate and endDate
  const current = new Date(startDate + 'T12:00:00');
  const end = new Date(endDate + 'T12:00:00');

  while (current <= end) {
    const y = current.getFullYear();
    const m = String(current.getMonth() + 1).padStart(2, '0');
    const day = String(current.getDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${day}`;

    const dayData = getDay(dateStr);
    for (const mealType of Object.keys(dayData.meals || {})) {
      for (const food of dayData.meals[mealType]) {
        foods.push({
          ...food,
          date: dateStr,
          mealType: mealType,
        });
      }
    }

    current.setDate(current.getDate() + 1);
  }

  return foods;
}

export function getStreak() {
  let streak = 0;
  const today = todayStr();
  for (let i = 0; i < 365; i++) {
    const dateStr = shiftDate(today, -i);
    const day = getDay(dateStr);
    const total = Object.values(day.meals || {}).reduce((sum, arr) => sum + (arr?.length || 0), 0);
    if (total === 0) {
      // Allow today to be empty without breaking streak
      if (i === 0) continue;
      break;
    }
    streak++;
  }
  return streak;
}
