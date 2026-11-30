import {
  CalendarDate,
  GregorianCalendar,
  PersianCalendar,
  fromDate,
  toCalendar,
  toCalendarDateTime,
  toZoned,
  Time,
} from "@internationalized/date";
import type { Deadline } from "./types";

export const DEFAULT_TASK_TIMEZONE = "Asia/Tehran";
export function normalizeDigits(input: string): string {
  return input.replace(/[۰-۹٠-٩]/g, (character) =>
    String("۰۱۲۳۴۵۶۷۸۹".includes(character) ? "۰۱۲۳۴۵۶۷۸۹".indexOf(character) : "٠١٢٣٤٥٦٧٨٩".indexOf(character)),
  );
}
export function validTimezone(value: string): boolean {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}
export class DeadlineInputError extends Error {
  constructor() {
    super("INVALID_DEADLINE");
    this.name = "DeadlineInputError";
  }
}
export interface DateInput {
  calendar: "gregorian" | "persian";
  date: string | null;
  relative_days: number | null;
  time: string | null;
}
export function resolveDeadline(input: DateInput, timezone: string, requestedAt: Date): Deadline {
  if (!validTimezone(timezone) || !Number.isFinite(requestedAt.getTime())) throw new DeadlineInputError();
  let date: CalendarDate;
  if (input.relative_days !== null) {
    if (
      input.date !== null ||
      !Number.isSafeInteger(input.relative_days) ||
      input.relative_days < -3660 ||
      input.relative_days > 3660
    )
      throw new DeadlineInputError();
    const local = fromDate(requestedAt, timezone);
    date = new CalendarDate(local.year, local.month, local.day).add({ days: input.relative_days });
  } else {
    if (!input.date || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new DeadlineInputError();
    const [year, month, day] = input.date.split("-").map(Number);
    const calendar = input.calendar === "persian" ? new PersianCalendar() : new GregorianCalendar();
    const candidate = new CalendarDate(calendar, year, month, day);
    // Calendar constructors constrain out-of-range values; reject rather than silently normalize.
    if (candidate.year !== year || candidate.month !== month || candidate.day !== day || year < 1 || year > 9999)
      throw new DeadlineInputError();
    date = toCalendar(candidate, new GregorianCalendar());
  }
  let time = new Time(23, 59, 59, 999);
  if (input.time !== null) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new DeadlineInputError();
    const [hour, minute] = input.time.split(":").map(Number);
    time = new Time(hour, minute);
  }
  try {
    const zoned = toZoned(toCalendarDateTime(date, time), timezone, "reject");
    return { due_at: zoned.toDate(), due_has_time: input.time !== null };
  } catch {
    throw new DeadlineInputError();
  }
}
export function defaultDeadline(requestedAt: Date, timezone: string): Deadline {
  return resolveDeadline({ calendar: "gregorian", date: null, relative_days: 7, time: null }, timezone, requestedAt);
}
export function parseDeadlineCommand(input: string, timezone: string): Deadline {
  const normalized = normalizeDigits(input.trim());
  if (["clear", "حذف", "پاک", "ندارد"].includes(normalized.toLowerCase())) return { due_at: null, due_has_time: false };
  const match = /^(\d{4})([-/])(\d{2})\2(\d{2})(?:\s+([0-2]\d:[0-5]\d))?$/.exec(normalized);
  if (!match) throw new DeadlineInputError();
  return resolveDeadline(
    {
      calendar: match[2] === "/" ? "persian" : "gregorian",
      date: [match[1], match[3], match[4]].join("-"),
      relative_days: null,
      time: match[5] ?? null,
    },
    timezone,
    new Date(),
  );
}
export function formatDeadline(deadline: Deadline, timezone: string): string | null {
  if (!deadline.due_at) return null;
  return (
    new Intl.DateTimeFormat("fa-IR", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(deadline.due_has_time ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const } : {}),
    }).format(deadline.due_at) +
    " (" +
    timezone +
    ")"
  );
}
export function deadlineContext(requestedAt: Date, timezone: string): string {
  const local = fromDate(requestedAt, timezone);
  const persian = toCalendar(local, new PersianCalendar());
  return JSON.stringify({
    requested_at: requestedAt.toISOString(),
    timezone,
    gregorian_date: local.toString().slice(0, 10),
    persian_date: [persian.year, String(persian.month).padStart(2, "0"), String(persian.day).padStart(2, "0")].join(
      "-",
    ),
    weekday: new Intl.DateTimeFormat("en", { timeZone: timezone, weekday: "long" }).format(requestedAt),
  });
}
