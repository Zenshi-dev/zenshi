import { describe, expect, it } from "vitest";
import {
  CronExpressionError,
  isLeapYear,
  isValidCronExpression,
  nextRunAt,
  parseCronExpression,
} from "../src/cron.js";

describe("5-field cron parser & evaluator", () => {
  it("parses *, */n, ranges a-b, lists a,b,c, step ranges a-b/n, and 0/7 Sunday", () => {
    const step15 = parseCronExpression("*/15 9-17 1,15 1-12/3 1-5");
    expect(step15.minute.values).toEqual([0, 15, 30, 45]);
    expect(step15.hour.values).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(step15.dayOfMonth.values).toEqual([1, 15]);
    expect(step15.month.values).toEqual([1, 4, 7, 10]);
    expect(step15.dayOfWeek.values).toEqual([1, 2, 3, 4, 5]);

    const sunday7 = parseCronExpression("0 8 * * 7");
    expect(sunday7.dayOfWeek.values).toEqual([0]);
    expect(sunday7.matches(new Date("2026-03-01T08:00:00.000Z"), { utc: true })).toBe(true);

    const stepRange = parseCronExpression("10-40/10 * * * *");
    expect(stepRange.minute.values).toEqual([10, 20, 30, 40]);
  });

  it("computes exact nextRunAt across */15, weekdays 1-5, month rollovers, and year rollovers", () => {
    // */15 rollover across hour & year boundary
    const dec31 = new Date("2026-12-31T23:55:00.000Z");
    expect(nextRunAt("*/15 * * * *", dec31, { utc: true }).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );

    // Strictly after exact match (never returns the exact same minute)
    const exactMatch = new Date("2026-06-01T09:00:00.000Z");
    expect(nextRunAt("0 9 * * *", exactMatch, { utc: true }).toISOString()).toBe(
      "2026-06-02T09:00:00.000Z",
    );

    // One millisecond before match lands on the upcoming minute
    const justBefore = new Date("2026-06-01T08:59:59.999Z");
    expect(nextRunAt("0 9 * * *", justBefore, { utc: true }).toISOString()).toBe(
      "2026-06-01T09:00:00.000Z",
    );

    // Weekdays 1-5 skips Saturday & Sunday (2026-03-06 is Friday)
    const fridayEvening = new Date("2026-03-06T18:00:00.000Z");
    expect(nextRunAt("30 9 * * 1-5", fridayEvening, { utc: true }).toISOString()).toBe(
      "2026-03-09T09:30:00.000Z",
    );

    // Day 31 skips 30-day April and lands on May 31
    const afterMarch31 = new Date("2026-03-31T00:01:00.000Z");
    expect(nextRunAt("0 0 31 * *", afterMarch31, { utc: true }).toISOString()).toBe(
      "2026-05-31T00:00:00.000Z",
    );

    // Jan 31 -> Feb 1 month rollover
    const jan31End = new Date("2026-01-31T23:59:30.000Z");
    expect(nextRunAt("0 0 1 * *", jan31End, { utc: true }).toISOString()).toBe(
      "2026-02-01T00:00:00.000Z",
    );
  });

  it("handles leap years accurately including century non-leap year 2100", () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2026)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);

    const feb29_2024 = new Date("2024-02-29T00:00:00.000Z");
    expect(nextRunAt("0 0 29 2 *", feb29_2024, { utc: true }).toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );

    const after2096 = new Date("2096-03-01T00:00:00.000Z");
    expect(nextRunAt("0 0 29 2 *", after2096, { utc: true }).toISOString()).toBe(
      "2104-02-29T00:00:00.000Z",
    );
  });

  it("applies POSIX OR semantics when both day-of-month and day-of-week are restricted", () => {
    // 2026-03-01 is Sunday, 2026-03-02 is Monday, 2026-03-15 is Sunday
    const march1 = new Date("2026-03-01T00:00:00.000Z");
    // 15th of month OR Mondays -> hits Monday March 2 first
    expect(nextRunAt("0 9 15 * 1", march1, { utc: true }).toISOString()).toBe(
      "2026-03-02T09:00:00.000Z",
    );
  });

  it("rejects malformed, out-of-bounds, and impossible calendar cron expressions", () => {
    const invalidExpressions = [
      "",
      "* * *",
      "* * * * * *",
      "60 * * * *",
      "* 24 * * *",
      "* * 0 * *",
      "* * 32 * *",
      "* * * 0 *",
      "* * * 13 *",
      "* * * * 8",
      "*/0 * * * *",
      "*/61 * * * *",
      "10-5 * * * *",
      "1,,2 * * * *",
      ",1 * * * *",
      "abc * * * *",
      "1/2/3 * * * *",
      "1-2-3 * * * *",
    ];

    for (const expr of invalidExpressions) {
      expect(() => parseCronExpression(expr)).toThrow(CronExpressionError);
      expect(isValidCronExpression(expr)).toBe(false);
    }

    // Impossible date: February 31 never exists
    expect(() =>
      nextRunAt("0 0 31 2 *", new Date("2026-01-01T00:00:00.000Z"), { utc: true }),
    ).toThrow(CronExpressionError);
    expect(isValidCronExpression("0 0 31 2 *")).toBe(false);
    expect(isValidCronExpression("*/15 9-17 * * 1-5")).toBe(true);
  });
});
