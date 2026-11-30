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
export function richButton(label: string, action: string, id: string, style = "link"): string {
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
      "</b><br>" +
      escapeTaskText(task.description).replace(/\n/g, "<br>") +
      "</p>",
    "<p>" +
      strings.statusNames[task.status] +
      " · " +
      strings.priority +
      ": " +
      strings.priorityNames[task.priority] +
      "<br>" +
      strings.assignee +
      ": " +
      assigneeText(task) +
      " " +
      richButton(
        task.assignee_telegram_id === null ? strings.addField : strings.removeField,
        task.assignee_telegram_id === null ? "claim" : "release",
        task.id,
      ) +
      "<br>" +
      strings.due +
      ": " +
      escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline) +
      " " +
      richButton(strings.addField, "due", task.id) +
      "</p>",
    "<p>" +
      richButton(terminal ? strings.reopen : strings.markDone, terminal ? "open" : "done", task.id) +
      "　" +
      richButton(strings.removeTask, "delete", task.id) +
      "</p>",
  ].join("\n");
}
export function renderAcknowledgement(text: string, requestId: string, retry: boolean): string {
  return richNotice(text) + (retry ? "<p>" + richButton(strings.retry, "retry", requestId) + "</p>" : "");
}
export function renderDeletionConfirmation(number: number, token: string): string {
  return (
    richNotice(strings.deleteQuestion(number)) +
    "<p>" +
    richButton(strings.confirmDelete, "delete_confirm", token, "danger") +
    "　" +
    richButton(strings.keepTask, "delete_cancel", token) +
    "</p>"
  );
}
export function renderRichTaskList(tasks: Task[], failed: TaskRequest[], timezone: string, title: string): string {
  const content = ["<h3>" + escapeTaskText(title) + "</h3>"];
  for (const task of tasks)
    content.push(
      "<p>" +
        richButton("#" + task.number + " " + [...task.title].slice(0, 80).join(""), "show", task.id) +
        "<br>" +
        strings.statusIcons[task.status] +
        " " +
        strings.statusNames[task.status] +
        " · " +
        strings.priorityNames[task.priority] +
        "<br>" +
        strings.assignee +
        ": " +
        assigneeText(task, 40) +
        "<br>" +
        strings.due +
        ": " +
        escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline) +
        "</p>",
    );
  if (!tasks.length) content.push(richNotice(strings.noTasks));
  if (failed.length)
    content.push(
      "<h3>" +
        escapeTaskText(strings.failedRequests) +
        "</h3>" +
        failed
          .map(
            (request) =>
              "<p>" +
              escapeTaskText([...request.request_text].slice(0, 60).join("")) +
              " " +
              richButton(strings.retry, "retry", request.id) +
              "</p>",
          )
          .join(""),
    );
  return content.join("\n");
}

export function renderOverdueReminder(task: Task): string {
  return (
    "<p>😢 " +
    assigneeText(task) +
    " " +
    escapeTaskText(strings.overdueReminder(task.number, task.title)) +
    "</p><p>" +
    richButton(strings.showCard, "show", task.id) +
    "</p>"
  );
}
