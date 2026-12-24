const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function istDateString(now = new Date()) {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

// The end is exclusive so a lead at the next midnight belongs to the next day.
export function istDayWindow(ymd) {
  const start = new Date(`${ymd}T00:00:00+05:30`);
  const end = new Date(start.getTime() + DAY_MS);
  return { start, end };
}

export function previousIstDayWindow(now = new Date()) {
  const previous = new Date(now.getTime() + IST_OFFSET_MS);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const ymd = previous.toISOString().slice(0, 10);
  return { ymd, ...istDayWindow(ymd) };
}
