/// <reference lib="es2022.intl" />
import { InlineKeyboard } from "grammy";
import { DEFAULT_TASK_TIMEZONE, formatDeadline } from "./dates";
import { strings } from "./strings";
import { TASK_PRIORITIES, TASK_STATUSES, type Task, type TaskRequest } from "./types";
import type { TaskCardMenu } from "./menus";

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
const cardTextSegmenter = new Intl.Segmenter("fa", { granularity: "grapheme" });
const CARD_LINE_LENGTH = 68;
function cardText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap((paragraph) => {
      const wrapped: string[] = [];
      let line: string[] = [];
      for (const word of paragraph.match(/\S+/gu) ?? []) {
        const characters = Array.from(cardTextSegmenter.segment(word), (part) => part.segment);
        if (line.length && line.length + 1 + characters.length <= CARD_LINE_LENGTH) {
          line.push(" ", ...characters);
          continue;
        }
        if (line.length) wrapped.push(line.join(""));
        line = [];
        for (let offset = 0; offset < characters.length; offset += CARD_LINE_LENGTH) {
          const chunk = characters.slice(offset, offset + CARD_LINE_LENGTH);
          if (offset + CARD_LINE_LENGTH < characters.length) wrapped.push(chunk.join(""));
          else line = chunk;
        }
      }
      wrapped.push(line.join(""));
      return wrapped;
    });
  return lines.map(escapeTaskText).join("<br>");
}
export function renderTaskCard(task: Task, timezone = DEFAULT_TASK_TIMEZONE): string {
  const fields = [
    [
      strings.status,
      escapeTaskText(strings.statusNames[task.status]),
      richButton(strings.editField, "edit_status", task.id),
    ],
    [
      strings.priority,
      escapeTaskText(strings.priorityNames[task.priority]),
      richButton(strings.editField, "edit_priority", task.id),
    ],
    [
      strings.assignee,
      assigneeText(task),
      richButton(
        task.assignee_telegram_id === null ? strings.addField : strings.removeField,
        task.assignee_telegram_id === null ? "claim" : "release",
        task.id,
      ),
    ],
    [
      strings.due,
      escapeTaskText(formatDeadline(task, timezone) ?? strings.noDeadline),
      richButton(strings.editField, "due", task.id),
    ],
  ];
  return [
    "<p><b>" +
      cardText(strings.statusIcons[task.status] + " #" + task.number + " " + task.title) +
      "</b></p><p>" +
      cardText(task.description) +
      "</p>",
    "<table bordered compact>" +
      fields
        .map(
          ([label, value, button]) =>
            '<tr><td align="right"><b>' +
            escapeTaskText(label) +
            '</b></td><td align="right">' +
            value +
            '</td><td align="left">' +
            button +
            "</td></tr>",
        )
        .join("") +
      "</table>",
  ].join("\n");
}
export function taskKeyboard(task: Task, menu?: TaskCardMenu): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  if (!menu) {
    const terminal = task.status === "done" || task.status === "cancelled";
    return keyboard.add({
      text: terminal ? strings.reopen : strings.markDone,
      callback_data: "task:" + (terminal ? "open" : "done") + ":" + task.id,
      style: terminal ? "primary" : "success",
    });
  }
  const options =
    menu.kind === "status"
      ? TASK_STATUSES.map((value) => ({
          label: strings.statusIcons[value] + " " + strings.statusNames[value],
          action: "status_" + value,
        }))
      : [...TASK_PRIORITIES]
          .reverse()
          .map((value) => ({ label: strings.priorityNames[value], action: "priority_" + value }));
  for (let index = 0; index < options.length; index++) {
    if (index && index % 2 === 0) keyboard.row();
    keyboard.text(options[index].label, "task:" + options[index].action + ":" + menu.token);
  }
  return keyboard.row().text(strings.cancelEdit, "task:edit_cancel:" + menu.token);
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
    strings.removeColumn,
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
      "</td><td>" +
      richButton(strings.removeTask, "delete", task.id, "danger") +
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
