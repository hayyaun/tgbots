import { InlineKeyboard } from "grammy";
import { strings } from "./strings";
import type { Task } from "./types";

export function escapeTaskText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderTaskCard(task: Task): string {
  return [
    (task.completed ? "✅ " : "☐ ") + "<b>" + escapeTaskText(task.title) + "</b>",
    "",
    escapeTaskText(task.description),
    "",
    "<b>" + strings.priority + ":</b> " + strings.priorityNames[task.priority],
    "<b>" + strings.status + ":</b> " + (task.completed ? strings.done : strings.open),
  ].join("\n");
}

export function taskKeyboard(task: Task): InlineKeyboard {
  return new InlineKeyboard().text(
    task.completed ? strings.reopen : strings.markDone,
    "task:" + (task.completed ? "open" : "done") + ":" + task.id,
  );
}

export function retryKeyboard(requestId: string): InlineKeyboard {
  return new InlineKeyboard().text(strings.retry, "task:retry:" + requestId);
}
