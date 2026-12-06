// The unsigned queue formats every date together. Reuse the browser's locale
// formatters while preserving the weekday, month and Gregorian day labels.
const weekday = new Intl.DateTimeFormat(undefined, { weekday:'long' });
const month = new Intl.DateTimeFormat(undefined, { month:'short' });

export function unsignedDayTitle(day) {
  const date = new Date(`${day}T12:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  return `${weekday.format(date).toUpperCase()} ${month.format(date).toUpperCase()} ${String(date.getDate()).padStart(2, '0')}`;
}
