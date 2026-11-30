import { describe, expect, it } from "vitest";
import {
  deadlineContext,
  formatDeadline,
  normalizeDigits,
  parseDeadlineCommand,
  resolveDeadline,
  validTimezone,
} from "../src/taskbot/dates";
import { parseTaskNumber } from "../src/taskbot/input";
const reference = new Date("2026-11-30T22:00:00Z");

describe("TaskouBot calendar and timezone boundaries", () => {
  it("converts Persian New Year using calendar arithmetic, without AI calendar conversion", () => {
    expect(parseDeadlineCommand("۱۴۰۵/۰۱/۰۱ ۱۲:۳۰", "Asia/Tehran")).toEqual({
      due_at: new Date("2026-03-21T09:00:00Z"),
      due_has_time: true,
    });
  });
  it("uses the end of the requested local day for date-only deadlines", () => {
    expect(parseDeadlineCommand("2026-12-06", "Asia/Tehran")).toEqual({
      due_at: new Date("2026-12-06T20:29:59.999Z"),
      due_has_time: false,
    });
    expect(parseDeadlineCommand("۱۴۰۵/۰۹/۱۵", "Asia/Tehran").due_at?.toISOString()).toBe("2026-12-06T20:29:59.999Z");
  });
  it("resolves tomorrow from the original request's local date across UTC midnight", () => {
    expect(
      resolveDeadline(
        { calendar: "gregorian", date: null, relative_days: 1, time: null },
        "Asia/Tehran",
        reference,
      ).due_at?.toISOString(),
    ).toBe("2026-12-02T20:29:59.999Z");
    expect(reference.toISOString()).toBe("2026-11-30T22:00:00.000Z");
  });
  it.each([
    "2026-02-29",
    "2026-04-31",
    "2026-00-01",
    "2026-13-01",
    "2026-01-00",
    "2026-01-32",
    "۱۴۰۴/۱۲/۳۰",
    "1405/07/31",
    "2026-12-06 24:00",
    "2026-12-06 12:60",
    "2026-12-06 9:00",
    "next week",
    "2026-12-06 18:00Z",
  ])("rejects invalid or unspecified syntax: %s", (value) => {
    expect(() => parseDeadlineCommand(value, "Asia/Tehran")).toThrow("INVALID_DEADLINE");
  });
  it("accepts actual leap days in both calendars", () => {
    expect(parseDeadlineCommand("2028-02-29", "UTC").due_at?.toISOString()).toBe("2028-02-29T23:59:59.999Z");
    expect(parseDeadlineCommand("1403/12/30", "Asia/Tehran").due_at?.toISOString()).toBe("2025-03-20T20:29:59.999Z");
  });
  it.each(["2026-03-08 02:30", "2026-11-01 01:30"])(
    "rejects nonexistent/ambiguous daylight-saving wall-clock time: %s",
    (value) => {
      expect(() => parseDeadlineCommand(value, "America/New_York")).toThrow("INVALID_DEADLINE");
    },
  );
  it("relative dates keep the local day across a DST change", () => {
    const value = resolveDeadline(
      { calendar: "gregorian", date: null, relative_days: 1, time: "12:00" },
      "America/New_York",
      new Date("2026-03-07T17:00:00Z"),
    );
    expect(value.due_at?.toISOString()).toBe("2026-03-08T16:00:00.000Z");
  });
  it.each([-3661, 1.5, 3661, NaN])("rejects invalid relative day counts: %s", (relative_days) => {
    expect(() =>
      resolveDeadline({ calendar: "gregorian", date: null, relative_days, time: null }, "UTC", reference),
    ).toThrow();
  });
  it("accepts an explicitly requested yesterday deadline", () => {
    expect(
      resolveDeadline(
        { calendar: "gregorian", date: null, relative_days: -1, time: null },
        "Asia/Tehran",
        reference,
      ).due_at?.toISOString(),
    ).toBe("2026-11-30T20:29:59.999Z");
  });
  it("rejects contradictory date inputs and invalid zones", () => {
    expect(() =>
      resolveDeadline({ calendar: "gregorian", date: "2026-12-06", relative_days: 1, time: null }, "UTC", reference),
    ).toThrow();
    expect(validTimezone("Mars/Olympus")).toBe(false);
    expect(validTimezone("Asia/Tehran")).toBe(true);
    expect(() => parseDeadlineCommand("2026-12-06", "Mars/Olympus")).toThrow();
  });
  it.each(["clear", "پاک", "حذف", "ندارد"])("clears a deadline with %s", (value) => {
    expect(parseDeadlineCommand(value, "Asia/Tehran")).toEqual({ due_at: null, due_has_time: false });
  });
  it("displays Persian dates with explicit timezone and includes time only when specified", () => {
    const timed = parseDeadlineCommand("2026-12-06 18:00", "Asia/Tehran");
    expect(formatDeadline(timed, "Asia/Tehran")).toContain("۱۸:۰۰");
    expect(formatDeadline({ ...timed, due_has_time: false }, "Asia/Tehran")).not.toContain(":");
    expect(formatDeadline(timed, "Asia/Tehran")).toContain("Asia/Tehran");
    expect(formatDeadline({ due_at: null, due_has_time: false }, "UTC")).toBeNull();
  });
  it("provides trusted original local Gregorian/Persian dates and weekday for AI", () => {
    expect(JSON.parse(deadlineContext(reference, "Asia/Tehran"))).toMatchObject({
      requested_at: reference.toISOString(),
      timezone: "Asia/Tehran",
      gregorian_date: "2026-12-01",
      persian_date: "1405-09-10",
      weekday: "Tuesday",
    });
  });
  it("parses short references in Persian/Arabic digits without accepting overflow or extra tokens as part of the number", () => {
    expect(normalizeDigits("۱۲٣۴")).toBe("1234");
    expect(parseTaskNumber("#۲۴ فردا")).toEqual({ number: 24, rest: "فردا" });
    for (const input of ["0", "-1", "1.5", "2147483648", "x24", "#", "24x"]) expect(parseTaskNumber(input)).toBeNull();
  });
});
