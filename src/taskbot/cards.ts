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
export function richButton(
  label: string,
  action: string,
  id: string,
  style: "link" | "primary" | "success" | "danger" = "link",
): string {
  return (
    '<tg-button type="callback_data" style="' +
    style +
    '" data="task:' +
    action +
    ":" +
    id +
    '">' +
    escapeTaskText(label) +
    "</tg-button>"
  );
}
export function richNotice(text: string): string {
  return "<p>" + escapeTaskText(text).replace(/\n/g, "<br>") + "</p>";
}
export function renderTaskCard(task: Task, timezone = DEFAULT_TASK_TIMEZONE): string {
  const terminal = task.status === "done" || task.status === "cancelled";
  return [
    "<p><b>" +
      strings.statusIcons[task.status] +
      " #" +
      task.number +
      " " +
      escapeTaskText(task.title) +
      "</b></p><p>" +
      escapeTaskText(task.description).replace(/\n/g, "<br>") +
      "</p>",
    "<p><b>" +
      strings.status +
      ":</b> " +
      strings.statusNames[task.status] +
      " · <b>" +
      strings.priority +
      ":</b> " +
      strings.priorityNames[task.priority] +
      "<br><b>" +
      strings.assignee +
      ":</b> " +
      assigneeText(task) +
      " " +
      richButton(
        task.assignee_telegram_id === null ? strings.addField : strings.removeField,
        task.assignee_telegram_id === null ? "claim" : "release",
        task.id,
      ) +
      "<br><b>" +
      strings.due +
      ":</b> " +
      escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline) +
      " " +
      richButton(strings.addField, "due", task.id) +
      "</p>",
    "<p>" +
      richButton(
        terminal ? strings.reopen : strings.markDone,
        terminal ? "open" : "done",
        task.id,
        terminal ? "primary" : "success",
      ) +
      " " +
      richButton(strings.removeTask, "delete", task.id, "danger") +
      "</p>",
  ].join("\n");
}
export function retryKeyboard(requestId: string): InlineKeyboard {
  return new InlineKeyboard().text(strings.retry, "task:retry:" + requestId);
}
export function deletionKeyboard(token: string): InlineKeyboard {
  return new InlineKeyboard()
    .text(strings.confirmDelete, "task:delete_confirm:" + token)
    .text(strings.keepTask, "task:delete_cancel:" + token);
}
export function taskLinkKeyboard(taskId: string): InlineKeyboard {
  return new InlineKeyboard().text(strings.showCard, "task:show:" + taskId);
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

export function renderOverdueReminder(task: Task): string {
  return (
    "<p>😢 " + assigneeText(task) + " " + escapeTaskText(strings.overdueReminder(task.number, task.title)) + "</p>"
  );
}
