export class CronExpressionError extends Error {
  public readonly expression: string;

  public constructor(expression: string, reason: string) {
    super(`Invalid cron expression "${expression}": ${reason}`);
    this.name = "CronExpressionError";
    this.expression = expression;
  }
}

export interface CronFieldValues {
  readonly raw: string;
  readonly isWildcard: boolean;
  readonly values: readonly number[];
  readonly set: ReadonlySet<number>;
}

export interface CronEvalOptions {
  readonly utc?: boolean;
}

export interface ParsedCronExpression {
  readonly expression: string;
  readonly minute: CronFieldValues;
  readonly hour: CronFieldValues;
  readonly dayOfMonth: CronFieldValues;
  readonly month: CronFieldValues;
  readonly dayOfWeek: CronFieldValues;
  matches(date: Date, options?: CronEvalOptions): boolean;
  nextRunAt(fromDate?: Date, options?: CronEvalOptions): Date;
}

interface FieldSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly normalizeSevenToZero?: boolean;
}

const FIELD_SPECS: readonly [FieldSpec, FieldSpec, FieldSpec, FieldSpec, FieldSpec] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7, normalizeSevenToZero: true },
];

const STRICT_INT_REGEX = /^\d+$/;
const MAX_SEARCH_YEARS = 9;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function parseStrictInt(token: string, expression: string, fieldName: string): number {
  if (!STRICT_INT_REGEX.test(token)) {
    throw new CronExpressionError(
      expression,
      `invalid integer "${token}" in ${fieldName} field`,
    );
  }
  return Number.parseInt(token, 10);
}

function parseCronField(
  raw: string,
  spec: FieldSpec,
  expression: string,
): CronFieldValues {
  if (raw.length === 0) {
    throw new CronExpressionError(expression, `empty ${spec.name} field`);
  }

  const values = new Set<number>();
  const span = spec.max - spec.min + 1;
  const parts = raw.split(",");

  for (const part of parts) {
    if (part.length === 0) {
      throw new CronExpressionError(
        expression,
        `empty list element in ${spec.name} field "${raw}"`,
      );
    }

    const slashSegments = part.split("/");
    if (slashSegments.length > 2) {
      throw new CronExpressionError(
        expression,
        `multiple '/' separators in ${spec.name} segment "${part}"`,
      );
    }

    const basePart = slashSegments[0]!;
    const stepPart = slashSegments[1];

    let step = 1;
    if (stepPart !== undefined) {
      step = parseStrictInt(stepPart, expression, `${spec.name} step`);
      if (step <= 0 || step > span) {
        throw new CronExpressionError(
          expression,
          `step "${stepPart}" out of bounds [1..${span}] in ${spec.name} field`,
        );
      }
    }

    let rangeStart: number;
    let rangeEnd: number;

    if (basePart === "*") {
      rangeStart = spec.min;
      rangeEnd = spec.normalizeSevenToZero ? 6 : spec.max;
    } else if (basePart.includes("-")) {
      const dashSegments = basePart.split("-");
      if (dashSegments.length !== 2) {
        throw new CronExpressionError(
          expression,
          `invalid range "${basePart}" in ${spec.name} field`,
        );
      }
      rangeStart = parseStrictInt(dashSegments[0]!, expression, spec.name);
      rangeEnd = parseStrictInt(dashSegments[1]!, expression, spec.name);
      if (rangeStart < spec.min || rangeStart > spec.max) {
        throw new CronExpressionError(
          expression,
          `range start ${rangeStart} out of bounds [${spec.min}..${spec.max}] in ${spec.name} field`,
        );
      }
      if (rangeEnd < spec.min || rangeEnd > spec.max) {
        throw new CronExpressionError(
          expression,
          `range end ${rangeEnd} out of bounds [${spec.min}..${spec.max}] in ${spec.name} field`,
        );
      }
      if (rangeStart > rangeEnd) {
        throw new CronExpressionError(
          expression,
          `reversed range "${basePart}" in ${spec.name} field`,
        );
      }
    } else {
      const single = parseStrictInt(basePart, expression, spec.name);
      if (single < spec.min || single > spec.max) {
        throw new CronExpressionError(
          expression,
          `value ${single} out of bounds [${spec.min}..${spec.max}] in ${spec.name} field`,
        );
      }
      rangeStart = single;
      rangeEnd = stepPart !== undefined ? (spec.normalizeSevenToZero ? 6 : spec.max) : single;
      if (rangeStart > rangeEnd && spec.normalizeSevenToZero && rangeStart === 7) {
        // Handle `7/n` starting from Sunday (0)
        rangeStart = 0;
        rangeEnd = 6;
      }
    }

    for (let value = rangeStart; value <= rangeEnd; value += step) {
      const normalized = spec.normalizeSevenToZero && value === 7 ? 0 : value;
      values.add(normalized);
    }
  }

  const sorted = [...values].sort((a, b) => a - b);
  return {
    raw,
    isWildcard: raw === "*",
    values: sorted,
    set: values,
  };
}

function dayMatches(
  dayOfMonthField: CronFieldValues,
  dayOfWeekField: CronFieldValues,
  day: number,
  weekday: number,
): boolean {
  if (dayOfMonthField.isWildcard && dayOfWeekField.isWildcard) {
    return true;
  }
  if (dayOfMonthField.isWildcard) {
    return dayOfWeekField.set.has(weekday);
  }
  if (dayOfWeekField.isWildcard) {
    return dayOfMonthField.set.has(day);
  }
  // Standard POSIX cron semantics: when both DOM and DOW are restricted, either match satisfies.
  return dayOfMonthField.set.has(day) || dayOfWeekField.set.has(weekday);
}

function findNextValueAtOrAfter(sorted: readonly number[], minValue: number): number | undefined {
  for (const v of sorted) {
    if (v >= minValue) {
      return v;
    }
  }
  return undefined;
}

function computeDateParts(
  date: Date,
  utc: boolean,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} {
  if (utc) {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      weekday: date.getUTCDay(),
    };
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    weekday: date.getDay(),
  };
}

function buildCalendarDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  utc: boolean,
): Date | undefined {
  if (utc) {
    return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  }
  const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
  // Skip nonexistent local wall-clock times (e.g., DST spring-forward gaps).
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() + 1 !== month ||
    candidate.getDate() !== day ||
    candidate.getHours() !== hour ||
    candidate.getMinutes() !== minute
  ) {
    return undefined;
  }
  return candidate;
}

function getWeekdayForCalendarDay(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Evaluate whether `date` matches a parsed 5-field cron expression (down to
 * minute granularity).
 */
export function matchesCron(
  parsed: ParsedCronExpression,
  date: Date,
  options: CronEvalOptions = {},
): boolean {
  if (Number.isNaN(date.getTime())) {
    return false;
  }
  const parts = computeDateParts(date, options.utc ?? false);
  if (!parsed.month.set.has(parts.month)) return false;
  if (!dayMatches(parsed.dayOfMonth, parsed.dayOfWeek, parts.day, parts.weekday)) return false;
  if (!parsed.hour.set.has(parts.hour)) return false;
  return parsed.minute.set.has(parts.minute);
}

/**
 * Compute the next exact execution timestamp strictly after `fromDate` for a
 * parsed 5-field cron expression.
 */
export function computeNextCronRunAt(
  parsed: ParsedCronExpression,
  fromDate: Date = new Date(),
  options: CronEvalOptions = {},
): Date {
  if (Number.isNaN(fromDate.getTime())) {
    throw new CronExpressionError(parsed.expression, "fromDate is an invalid Date");
  }
  const utc = options.utc ?? false;

  // Start from the next whole minute strictly after `fromDate`.
  const startMs = Math.floor(fromDate.getTime() / 60_000) * 60_000 + 60_000;
  const startParts = computeDateParts(new Date(startMs), utc);

  const minYear = startParts.year;
  const maxYear = minYear + MAX_SEARCH_YEARS;

  for (let year = minYear; year <= maxYear; year += 1) {
    const startMonth = year === minYear ? startParts.month : 1;

    for (const month of parsed.month.values) {
      if (month < startMonth) continue;

      const maxDay = daysInMonth(year, month);
      const startDay = year === minYear && month === startParts.month ? startParts.day : 1;

      for (let day = startDay; day <= maxDay; day += 1) {
        const weekday = getWeekdayForCalendarDay(year, month, day);
        if (!dayMatches(parsed.dayOfMonth, parsed.dayOfWeek, day, weekday)) {
          continue;
        }

        const isStartDay =
          year === minYear && month === startParts.month && day === startParts.day;
        const startHour = isStartDay ? startParts.hour : 0;

        for (const hour of parsed.hour.values) {
          if (hour < startHour) continue;

          const isStartHour = isStartDay && hour === startParts.hour;
          const startMinute = isStartHour ? startParts.minute : 0;
          const minute = findNextValueAtOrAfter(parsed.minute.values, startMinute);
          if (minute === undefined) {
            continue;
          }

          const candidate = buildCalendarDate(year, month, day, hour, minute, utc);
          if (candidate !== undefined && candidate.getTime() > fromDate.getTime()) {
            return candidate;
          }
        }
      }
    }
  }

  throw new CronExpressionError(
    parsed.expression,
    `no matching calendar date found within ${MAX_SEARCH_YEARS} years`,
  );
}

/**
 * Parse and strictly validate a standard 5-field cron expression:
 * `<minute> <hour> <day-of-month> <month> <day-of-week>`.
 */
export function parseCronExpression(expression: string): ParsedCronExpression {
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    throw new CronExpressionError(expression, "expression cannot be empty");
  }

  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    throw new CronExpressionError(
      expression,
      `expected exactly 5 fields, received ${fields.length}`,
    );
  }

  const minute = parseCronField(fields[0]!, FIELD_SPECS[0], trimmed);
  const hour = parseCronField(fields[1]!, FIELD_SPECS[1], trimmed);
  const dayOfMonth = parseCronField(fields[2]!, FIELD_SPECS[2], trimmed);
  const month = parseCronField(fields[3]!, FIELD_SPECS[3], trimmed);
  const dayOfWeek = parseCronField(fields[4]!, FIELD_SPECS[4], trimmed);

  const parsed: ParsedCronExpression = {
    expression: trimmed,
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    matches(date: Date, options?: CronEvalOptions): boolean {
      return matchesCron(parsed, date, options);
    },
    nextRunAt(fromDate: Date = new Date(), options?: CronEvalOptions): Date {
      return computeNextCronRunAt(parsed, fromDate, options);
    },
  };

  return parsed;
}

/**
 * Convenience helper accepting either a raw cron string or pre-parsed cron
 * expression and returning the next exact execution timestamp after `fromDate`.
 */
export function nextRunAt(
  expressionOrParsed: string | ParsedCronExpression,
  fromDate: Date = new Date(),
  options: CronEvalOptions = {},
): Date {
  const parsed =
    typeof expressionOrParsed === "string"
      ? parseCronExpression(expressionOrParsed)
      : expressionOrParsed;
  return computeNextCronRunAt(parsed, fromDate, options);
}

/**
 * Return true if `expression` is a syntactically and semantically valid 5-field
 * cron expression (and matches at least one calendar date).
 */
export function isValidCronExpression(expression: string): boolean {
  try {
    const parsed = parseCronExpression(expression);
    parsed.nextRunAt(new Date(Date.UTC(2026, 0, 1, 0, 0, 0)), { utc: true });
    return true;
  } catch {
    return false;
  }
}
