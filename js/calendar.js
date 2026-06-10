// calendar.js — generate a downloadable .ics calendar event with a native alarm.
//
// Why this exists: iOS PWAs can't fire reliable background notifications when
// the app is closed. Rather than an in-app timer that only works while the app
// is open, we hand the OS a real calendar event whose VALARM fires a native
// reminder at test time. Pure string generation → works offline, no backend.
//
// On-device flow: tapping the generated file prompts iOS to add the event to
// Calendar; the alarm then fires as an ordinary calendar notification at the
// test time, even with the PWA closed.

function pad(n) { return String(n).padStart(2, '0'); }

// RFC 5545 UTC timestamp: YYYYMMDDTHHMMSSZ
function icsDate(d) {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
         `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

// Escape text per RFC 5545 (backslash, comma, semicolon, newline).
function icsEscape(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

const MEAL_LABEL = {
  breakfast: 'breakfast',
  lunch: 'lunch',
  dinner: 'dinner',
  snacks: 'snack',
  snack: 'snack',
};

export function buildTestReminderICS({ mealType, testTime, target, window }) {
  const start = testTime;
  const end = new Date(start.getTime() + 15 * 60 * 1000); // 15-minute event
  const meal = MEAL_LABEL[mealType] || mealType || 'meal';
  const summary = icsEscape('Test blood glucose');
  const desc = icsEscape(
    `${window || 1}hr post-${meal} glucose check.` +
    (target ? ` Target under ${target} mg/dL.` : '')
  );
  const uid = `${(crypto.randomUUID && crypto.randomUUID()) || Date.now()}@gdm-tracker`;

  // CRLF line endings are required by RFC 5545.
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//gdm-tracker//Glucose Reminder//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${desc}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${summary}`,
    'TRIGGER:PT0S', // fire at event start (= test time)
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n';
}

// Trigger a download / open of a Blob via a temporary <a download> link.
// Generic helper shared by downloadICS (Calendar) and CSV export.
export function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke after a tick so the open/import has a chance to read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Trigger a download / open of the .ics so the OS offers to add it to Calendar.
// Blob + <a download> is the broadly-compatible path (desktop + modern iOS).
// NOTE: the actual "iOS opens Calendar with the alarm" step can only be
// confirmed on-device; if it doesn't surface on her iPhone, swap this for a
// `data:text/calendar` navigation fallback.
export function downloadICS(ics, filename = 'reminder.ics') {
  downloadBlob(ics, filename, 'text/calendar;charset=utf-8');
}
