import { type Bot } from "grammy";
import {
  renderTaskCard,
  richNotice,
  renderOverdueReminder,
  retryKeyboard,
  taskLinkKeyboard,
  taskKeyboard,
} from "./cards";
import { strings } from "./strings";
import type { TaskCardMenu } from "./menus";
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
  editCard(task: Task, workspace: Workspace, menu?: TaskCardMenu): Promise<void>;
  removeCard(task: Task): Promise<void>;
  remind(workspace: Workspace, task: Task, threadId: number | null): Promise<void>;
}

export class BotTaskTelegram implements TaskTelegram {
  constructor(private readonly bot: Bot) {}
  async acknowledge(request: TaskRequest, text: string, retry: boolean) {
    const reply_markup = retry ? retryKeyboard(request.id) : { inline_keyboard: [] };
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
    const sent = await this.bot.api.sendRichMessage(
      workspace.telegram_chat_id.toString(),
      { html: renderTaskCard(task, workspace.timezone), is_rtl: true },
      {
        message_thread_id: threadId ?? undefined,
        reply_markup: taskKeyboard(task),
      },
    );
    return sent.message_id;
  }
  async editCard(task: Task, workspace: Workspace, menu?: TaskCardMenu) {
    if (task.card_chat_id === null || task.card_message_id === null) throw new TaskDeliveryError("DELIVERY_FAILED");
    await this.bot.api.editMessageText(
      task.card_chat_id.toString(),
      task.card_message_id,
      { html: renderTaskCard(task, workspace.timezone), is_rtl: true },
      {
        reply_markup: taskKeyboard(task, menu),
      },
    );
  }
  async remind(workspace: Workspace, task: Task, threadId: number | null) {
    await this.bot.api.sendRichMessage(
      workspace.telegram_chat_id.toString(),
      { html: renderOverdueReminder(task), is_rtl: true },
      {
        reply_markup: taskLinkKeyboard(task.id),
        message_thread_id: threadId ?? undefined,
        ...(task.card_chat_id === workspace.telegram_chat_id &&
        task.card_message_id !== null &&
        task.card_thread_id === threadId
          ? { reply_parameters: { message_id: task.card_message_id, allow_sending_without_reply: true } }
          : {}),
      },
    );
  }
  async removeCard(task: Task) {
    if (task.card_chat_id === null || task.card_message_id === null) return;
    try {
      await this.bot.api.deleteMessage(task.card_chat_id.toString(), task.card_message_id);
    } catch {
      // Owner-approved behavior when Telegram cannot remove an old/inaccessible card.
      await this.bot.api.editMessageText(
        task.card_chat_id.toString(),
        task.card_message_id,
        { html: richNotice(strings.deleted), is_rtl: true },
        {
          reply_markup: { inline_keyboard: [] },
        },
      );
    }
  }
}
