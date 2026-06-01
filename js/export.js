// export.js — doctor-facing exports (clinical logbook grid + CSV).
//
// Pure data→string transforms over readings/foods passed in by app.js, so this
// stays free of store/DOM imports and is trivially testable. The grid mirrors
// the date×slot logbook OBs expect; the CSV keeps every raw reading.

// Slot columns in clinical order. Keys match the glucose reading `type` values.
export const SLOTS = [
  { key: 'fasting',   label: 'Fasting' },
  { key: 'breakfast', label: 'After breakfast' },
  { key: 'lunch',     label: 'After lunch' },
  { key: 'dinner',    label: 'After dinner' },
  { key: 'snack',     label: 'After snack' },
];

function pad(n) { return String(n).padStart(2, '0'); }

function dateKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function timeLabel(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function dateLabel(key) {
  // key is YYYY-MM-DD; render as "Sat, May 30"
  const d = new Date(key + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

// Target applicable to a reading type.
function targetFor(type, targets) {
  return type === 'fasting' ? targets.fasting : targets.postMeal;
}

// Build the logbook grid: one row per date, one cell per slot. When a slot has
// multiple readings that day, the cell shows the latest (consistent with the
// in-app pairing rule); all readings still flow to the CSV. Cells carry value,
// time, and whether the value is over its target (for flagging in print).
//
// `readings`: array of { value, type, ts }. `targets`: { fasting, postMeal }.
// Returns { rows, summary, range }.
export function buildGlucoseGrid(readings, targets) {
  const byDate = new Map();
  for (const r of readings) {
    const k = dateKey(r.ts);
    if (!byDate.has(k)) byDate.set(k, {});
    const slots = byDate.get(k);
    // keep the latest reading per slot
    if (!slots[r.type] || r.ts > slots[r.type].ts) {
      slots[r.type] = r;
    }
  }

  const dateKeys = [...byDate.keys()].sort(); // oldest→newest
  const rows = dateKeys.map(k => {
    const slots = byDate.get(k);
    const cells = SLOTS.map(s => {
      const r = slots[s.key];
      if (!r) return { slot: s.key, empty: true };
      return {
        slot: s.key,
        value: r.value,
        time: timeLabel(r.ts),
        over: r.value > targetFor(r.type, targets),
      };
    });
    return { dateKey: k, dateLabel: dateLabel(k), cells };
  });

  // Summary across all readings in range.
  const total = readings.length;
  const inRange = readings.filter(r => r.value <= targetFor(r.type, targets)).length;
  const fasting = readings.filter(r => r.type === 'fasting');
  const postMeal = readings.filter(r => r.type !== 'fasting');
  const avg = list => list.length
    ? Math.round(list.reduce((s, r) => s + r.value, 0) / list.length)
    : null;

  const summary = {
    total,
    inRange,
    inRangePct: total ? Math.round((inRange / total) * 100) : 0,
    avgFasting: avg(fasting),
    avgPostMeal: avg(postMeal),
    fastingTarget: targets.fasting,
    postMealTarget: targets.postMeal,
  };

  const range = dateKeys.length
    ? { from: dateLabel(dateKeys[0]), to: dateLabel(dateKeys[dateKeys.length - 1]), days: dateKeys.length }
    : { from: null, to: null, days: 0 };

  return { rows, summary, range };
}

// CSV-escape a single field (RFC 4180: wrap in quotes if it contains comma,
// quote, or newline; double internal quotes).
function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Flat CSV of every reading (nothing collapsed), newest concerns aside — sorted
// oldest→newest. Optional `mealsByDate` adds carbs context per reading day/slot.
// `readings`: [{ value, type, ts }]. Returns a CSV string.
export function buildCSV(readings, targets, mealLabelFor) {
  const header = ['date', 'time', 'type', 'value_mg_dl', 'target', 'in_range'];
  const lines = [header.join(',')];

  const sorted = readings.slice().sort((a, b) => a.ts - b.ts);
  for (const r of sorted) {
    const target = targetFor(r.type, targets);
    const label = mealLabelFor ? mealLabelFor(r.type) : r.type;
    lines.push([
      dateKey(r.ts),
      timeLabel(r.ts),
      label,
      r.value,
      target,
      r.value <= target ? 'yes' : 'no',
    ].map(csvField).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// Filter readings to the last N days (or all when days is null/0).
export function filterByDays(readings, days) {
  if (!days) return readings.slice();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  return readings.filter(r => r.ts >= cutoff);
}
