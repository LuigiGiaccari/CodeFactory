function field(source, min, max) {
  const values = new Set();
  for (const part of source.split(",")) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw Error("Use numeric cron fields with *, lists, ranges or steps.");
    const [first, last] = match[1] === "*" ? [min, max] : match[1].split("-").map(Number);
    const end = last ?? (match[2] ? max : first);
    const step = Number(match[2] ?? 1);
    if (first < min || end > max || end < first || !Number.isSafeInteger(step) || step < 1)
      throw Error("Invalid cron range or step in " + source + ".");
    for (let value = first; value <= end; value += step) values.add(value);
  }
  return values;
}

// Evaluate the calendar in the host's local time zone. Walking actual minutes
// on matching days skips nonexistent wall times and visits both sides of a fold.
export function nextCronTime(expression, after = Date.now()) {
  if (typeof expression !== "string" || expression.length > 256)
    throw Error("Provide a five-field cron expression.");
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw Error("Provide minute, hour, day of month, month and day of week.");
  const ranges = [[0,59],[0,23],[1,31],[1,12],[0,7]];
  const [minutes,hours,days,months,weekdays] = parts.map((part,i)=>field(part,...ranges[i]));
  if (weekdays.has(7)) weekdays.add(0);
  const date = new Date((Math.floor(after / 60000) + 1) * 60000);
  // February 29 can be eight years away across a non-leap century.
  const limit = date.getFullYear() + 8;
  while (date.getFullYear() <= limit) {
    const day = days.has(date.getDate()), weekday = weekdays.has(date.getDay());
    const matchesDay = parts[2].startsWith("*") || parts[4].startsWith("*")
      ? day && weekday : day || weekday;
    if (!months.has(date.getMonth()+1) || !matchesDay) {
      date.setHours(24,0,0,0);
    } else {
      if (hours.has(date.getHours()) && minutes.has(date.getMinutes())) return date.getTime();
      date.setTime(date.getTime()+60000);
    }
  }
  throw Error("The cron expression has no matching calendar date.");
}
