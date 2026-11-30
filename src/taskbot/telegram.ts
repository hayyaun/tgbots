import { type Bot, InlineKeyboard } from "grammy";
import { renderTaskCard, retryKeyboard, taskKeyboard } from "./cards";
import { strings } from "./strings";
import type { Task, TaskRequest, Workspace } from "./types";

export class TaskDeliveryError extends Error {
  constructor(public readonly code: "TOPIC_PERMISSION" | "TOPIC_BUSY" | "DELIVERY_FAILED") {
    super(code);
    this.name = "TaskDeliveryError";
  }
}

export interface TaskTelegram {
  acknowledge(request: TaskRequest, text: string, retry: boolean): Promise<number>;
  createTopic(workspace: Workspace): Promise<number>;
  sendCard(workspace: Workspace, task: Task, threadId: number | null): Promise<number>;
  editCard(task: Task, workspace: Workspace): Promise<void>;
  removeCard(task: Task): Promise<void>;
}

export class BotTaskTelegram implements TaskTelegram {
  constructor(private readonly bot: Bot) {}
  async acknowledge(request: TaskRequest, text: string, retry: boolean) {
    const reply_markup = retry ? retryKeyboard(request.id) : new InlineKeyboard();
    if (request.acknowledgement_message_id !== null) {
      await this.bot.api.editMessageText(request.source_chat_id.toString(), request.acknowledgement_message_id, text, {
        reply_markup,
      });
      return request.acknowledgement_message_id;
    }
    const sent = await this.bot.api.sendMessage(request.source_chat_id.toString(), text, {
      message_thread_id: request.source_thread_id ?? undefined,
      reply_parameters: { message_id: request.source_message_id, allow_sending_without_reply: true },
      reply_markup,
    });
    return sent.message_id;
  }
  async createTopic(workspace: Workspace) {
    const member = await this.bot.api.getChatMember(workspace.telegram_chat_id.toString(), this.bot.botInfo.id);
    if (member.status !== "creator" && (member.status !== "administrator" || !member.can_manage_topics)) {
      throw new TaskDeliveryError("TOPIC_PERMISSION");
    }
    const topic = await this.bot.api.createForumTopic(workspace.telegram_chat_id.toString(), strings.topicName, {});
    return topic.message_thread_id;
  }
  async sendCard(workspace: Workspace, task: Task, threadId: number | null) {
    const sent = await this.bot.api.sendMessage(
      workspace.telegram_chat_id.toString(),
      renderTaskCard(task, workspace.timezone),
      {
        message_thread_id: threadId ?? undefined,
        parse_mode: "HTML",
        reply_markup: taskKeyboard(task),
      },
    );
    return sent.message_id;
  }
  async editCard(task: Task, workspace: Workspace) {
    if (task.card_chat_id === null || task.card_message_id === null) throw new TaskDeliveryError("DELIVERY_FAILED");
    await this.bot.api.editMessageText(
      task.card_chat_id.toString(),
      task.card_message_id,
      renderTaskCard(task, workspace.timezone),
      {
        parse_mode: "HTML",
        reply_markup: taskKeyboard(task),
      },
    );
  }
  async removeCard(task: Task) {
    if (task.card_chat_id === null || task.card_message_id === null) return;
    try {
      await this.bot.api.deleteMessage(task.card_chat_id.toString(), task.card_message_id);
    } catch {
      // Owner-approved behavior when Telegram cannot remove an old/inaccessible card.
      await this.bot.api.editMessageText(task.card_chat_id.toString(), task.card_message_id, strings.deleted, {
        reply_markup: new InlineKeyboard(),
      });
    }
  }
}
