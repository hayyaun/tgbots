import { InlineKeyboard } from "grammy";
import { DEFAULT_TASK_TIMEZONE, formatDeadline } from "./dates";
import { strings } from "./strings";
import type { Task, TaskRequest } from "./types";

export function escapeTaskText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export function assigneeText(task: Task, limit = 255): string {
  return task.assignee_telegram_id !== null && task.assignee_name !== null
    ? '<a href="tg://user?id=' +
        task.assignee_telegram_id.toString() +
        '">' +
        escapeTaskText([...task.assignee_name].slice(0, limit).join("")) +
        "</a>"
    : escapeTaskText(strings.unassigned);
}
export function renderTaskCard(task: Task, timezone = DEFAULT_TASK_TIMEZONE): string {
  return [
    strings.statusIcons[task.status] + " #" + task.number + " <b>" + escapeTaskText(task.title) + "</b>",
    "",
    escapeTaskText(task.description),
    "",
    "<b>" + strings.priority + ":</b> " + strings.priorityNames[task.priority],
    "<b>" + strings.status + ":</b> " + strings.statusNames[task.status],
    "<b>" + strings.assignee + ":</b> " + assigneeText(task),
    "<b>" + strings.due + ":</b> " + escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline),
  ].join("\n");
}
export function taskKeyboard(task: Task): InlineKeyboard {
  const terminal = task.status === "done" || task.status === "cancelled";
  const keyboard = new InlineKeyboard()
    .text(terminal ? strings.reopen : strings.markDone, "task:" + (terminal ? "open" : "done") + ":" + task.id)
    .text(strings.removeTask, "task:delete:" + task.id);
  if (!terminal) {
    keyboard.row();
    if (task.status !== "in_progress") keyboard.text(strings.startTask, "task:in_progress:" + task.id);
    if (task.status !== "blocked") keyboard.text(strings.blockTask, "task:blocked:" + task.id);
    keyboard.text(strings.cancelTask, "task:cancelled:" + task.id);
  }
  return keyboard
    .row()
    .text(
      task.assignee_telegram_id === null ? strings.claimTask : strings.releaseTask,
      "task:" + (task.assignee_telegram_id === null ? "claim" : "release") + ":" + task.id,
    )
    .text(strings.setDue, "task:due:" + task.id);
}
export function retryKeyboard(requestId: string): InlineKeyboard {
  return new InlineKeyboard().text(strings.retry, "task:retry:" + requestId);
}
export function deletionKeyboard(token: string): InlineKeyboard {
  return new InlineKeyboard()
    .text(strings.confirmDelete, "task:delete_confirm:" + token)
    .text(strings.keepTask, "task:delete_cancel:" + token);
}
export function renderRichTaskList(tasks: Task[], failed: TaskRequest[], timezone: string, title: string): string {
  const headers = [
    strings.taskNumber,
    strings.taskTitle,
    strings.status,
    strings.priority,
    strings.assignee,
    strings.due,
  ];
  const rows = tasks.map(
    (task) =>
      '<tr><td><tg-button type="callback_data" style="link" data="task:show:' +
      task.id +
      '">#' +
      task.number +
      "</tg-button></td><td>" +
      escapeTaskText([...task.title].slice(0, 80).join("")) +
      "</td><td>" +
      strings.statusIcons[task.status] +
      " " +
      strings.statusNames[task.status] +
      "</td><td>" +
      strings.priorityNames[task.priority] +
      "</td><td>" +
      assigneeText(task, 40) +
      "</td><td>" +
      escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline) +
      "</td></tr>",
  );
  const content = ["<h2>" + escapeTaskText(title) + "</h2>"];
  if (tasks.length)
    content.push(
      "<table bordered striped compact><tr>" +
        headers.map((header) => "<th>" + escapeTaskText(header) + "</th>").join("") +
        "</tr>" +
        rows.join("") +
        "</table>",
    );
  else content.push("<p>" + escapeTaskText(strings.noTasks) + "</p>");
  if (failed.length)
    content.push(
      "<h3>" +
        escapeTaskText(strings.failedRequests) +
        "</h3><ul>" +
        failed
          .map(
            (request) =>
              "<li>" +
              escapeTaskText([...request.request_text].slice(0, 60).join("")) +
              ' <tg-button type="callback_data" data="task:retry:' +
              request.id +
              '">' +
              escapeTaskText(strings.retry) +
              "</tg-button></li>",
          )
          .join("") +
        "</ul>",
    );
  return content.join("\n");
}
