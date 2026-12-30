/**
 * Five-field cron expressions (minute hour day-of-month month day-of-week).
 * Evaluated in the server's local timezone. Supports *, lists, ranges, and
 * step values. Day-of-week accepts 0-7 with both 0 and 7 meaning Sunday.
 */

export interface CronSchedule {
  expression: string;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  dayOfWeek?: boolean;
}

const FIELD_SPECS: FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day-of-week', min: 0, max: 7, dayOfWeek: true }
];

const MAX_SEARCH_DAYS = 366;

function parseInteger(text: string, label: string): number {
  if (!/^\d+$/.test(text)) {
    throw new Error(`Cron ${label} value "${text}" must be a number.`);
  }
  return Number(text);
}

function parseField(raw: string, spec: FieldSpec): Set<number> {
  const value = raw.trim();
  if (!value) throw new Error(`Cron ${spec.name} field is empty.`);
  const result = new Set<number>();
  for (const part of value.split(',')) {
    const token = part.trim();
    if (!token) throw new Error(`Cron ${spec.name} has an empty list item.`);
    const [rangePart, stepPart, extra] = token.split('/');
    if (extra !== undefined) {
      throw new Error(`Cron ${spec.name} "${token}" has too many "/" segments.`);
    }
    let step = 1;
    if (stepPart !== undefined) {
      step = parseInteger(stepPart, `${spec.name} step`);
      if (step < 1) throw new Error(`Cron ${spec.name} step must be at least 1.`);
    }

    let start: number;
    let end: number;
    if (rangePart === '*' || rangePart === '?') {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes('-')) {
      const [startRaw, endRaw, more] = rangePart.split('-');
      if (more !== undefined) {
        throw new Error(`Cron ${spec.name} range "${rangePart}" is invalid.`);
      }
      start = parseInteger(startRaw, spec.name);
      end = parseInteger(endRaw, spec.name);
      if (start > end) {
        throw new Error(`Cron ${spec.name} range "${rangePart}" starts after it ends.`);
      }
    } else {
      start = parseInteger(rangePart, spec.name);
      end = start;
    }

    if (start < spec.min || end > spec.max) {
      throw new Error(`Cron ${spec.name} values must be ${spec.min}-${spec.max}.`);
    }
    for (let current = start; current <= end; current += step) {
      result.add(spec.dayOfWeek ? current % 7 : current);
    }
  }
  if (result.size === 0) {
    throw new Error(`Cron ${spec.name} matches no values.`);
  }
  return result;
}

export function normalizeCronExpression(expression: string): string {
  return expression.trim().replace(/\s+/g, ' ');
}

export function parseCronExpression(expression: string): CronSchedule {
  const normalized = normalizeCronExpression(expression);
  if (!normalized) throw new Error('Cron expression is required.');
  const fields = normalized.split(' ');
  if (fields.length !== 5) {
    throw new Error('Cron expression must have 5 fields: minute hour day-of-month month day-of-week.');
  }
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields;
  return {
    expression: normalized,
    minutes: parseField(minuteRaw, FIELD_SPECS[0]),
    hours: parseField(hourRaw, FIELD_SPECS[1]),
    daysOfMonth: parseField(domRaw, FIELD_SPECS[2]),
    months: parseField(monthRaw, FIELD_SPECS[3]),
    daysOfWeek: parseField(dowRaw, FIELD_SPECS[4]),
    domRestricted: domRaw.trim() !== '*',
    dowRestricted: dowRaw.trim() !== '*'
  };
}

function matchesDay(schedule: CronSchedule, date: Date): boolean {
  const domMatch = schedule.daysOfMonth.has(date.getDate());
  const dowMatch = schedule.daysOfWeek.has(date.getDay());
  if (schedule.domRestricted && schedule.dowRestricted) {
    // Standard cron: when both day fields are restricted, either may match.
    return domMatch || dowMatch;
  }
  if (schedule.domRestricted) return domMatch;
  if (schedule.dowRestricted) return dowMatch;
  return true;
}

/** Return the next matching local minute strictly after `from`. */
export function nextCronRun(expression: string, from: Date = new Date()): Date {
  const schedule = parseCronExpression(expression);
  const candidate = new Date(from.getTime());
  candidate.setSeconds(0, 0);
  if (candidate.getTime() <= from.getTime()) {
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  const limit = from.getTime() + MAX_SEARCH_DAYS * 24 * 60 * 60 * 1000;

  while (candidate.getTime() <= limit) {
    if (
      schedule.months.has(candidate.getMonth() + 1) &&
      matchesDay(schedule, candidate) &&
      schedule.hours.has(candidate.getHours()) &&
      schedule.minutes.has(candidate.getMinutes())
    ) {
      return candidate;
    }
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  throw new Error(
    `Cron expression "${schedule.expression}" has no matching run within the next year.`
  );
}
