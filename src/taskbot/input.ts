import { TASK_PRIORITIES, TASK_STATUSES } from "./types";
import { normalizeDigits } from "./dates";
import type { MessageEntity } from "grammy/types";

export interface IncomingTaskMessage {
  text?: string;
  caption?: string;
  entities?: MessageEntity[];
  caption_entities?: MessageEntity[];
  reply_to_message?: { text?: string; caption?: string };
}

export const MAX_TASK_INPUT_LENGTH = 10_000;

// Telegram entity offsets use UTF-16 units, matching JavaScript's slice offsets.
export function extractTaskInput(message: IncomingTaskMessage, bot: { id: number; username?: string }): string | null {
  const text = message.text ?? message.caption ?? "";
  const entities = message.text !== undefined ? message.entities : message.caption_entities;
  const username = bot.username?.toLowerCase();
  const spans = (entities ?? []).filter((entity) => {
    const value = text.slice(entity.offset, entity.offset + entity.length).toLowerCase();
    if (entity.type === "mention") return !!username && value === "@" + username;
    if (entity.type === "text_mention") return entity.user.id === bot.id;
    if (entity.type !== "bot_command" || entity.offset !== 0) return false;
    return value === "/task" || (!!username && value === "/task@" + username);
  });
  if (!spans.length) return null;
  let request = text;
  for (const span of [...spans].sort((a, b) => b.offset - a.offset)) {
    request = request.slice(0, span.offset) + " " + request.slice(span.offset + span.length);
  }
  request = request.trim();
  const reference = message.reply_to_message?.text ?? message.reply_to_message?.caption;
  if (request && reference?.trim()) request += "\n\nReferenced message:\n" + reference.trim();
  return request;
}

export const TASK_ACTIONS = [
  "done",
  "open",
  "in_progress",
  "blocked",
  "cancelled",
  "claim",
  "release",
  "due",
  "delete",
  "delete_confirm",
  "delete_cancel",
  "retry",
  "show",
  "edit_status",
  "edit_priority",
  "edit_cancel",
  ...TASK_STATUSES.map((value) => `status_${value}` as const),
  ...TASK_PRIORITIES.map((value) => `priority_${value}` as const),
] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];
export function parseTaskAction(data: string): { action: TaskAction; id: string } | null {
  const match = /^task:([a-z_]+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(data);
  if (!match || !TASK_ACTIONS.includes(match[1].toLowerCase() as TaskAction)) return null;
  return { action: match[1].toLowerCase() as TaskAction, id: match[2].toLowerCase() };
}

export function parseTaskNumber(input: string): { number: number; rest: string } | null {
  const match = /^#?([0-9]+)(?:\s+([\s\S]*))?$/.exec(normalizeDigits(input.trim()));
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 && number <= 2147483647
    ? { number, rest: (match[2] ?? "").trim() }
    : null;
}
