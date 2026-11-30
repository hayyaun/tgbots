export interface TaskPrompt {
  taskId: string;
  workspaceId: string;
  chatId: number;
  threadId: number | null;
  actorId: number;
  messageId: number;
  expires: number;
  busy: boolean;
}

export class TaskInputPrompts {
  private readonly entries = new Map<string, TaskPrompt>();
  private key(chatId: number, messageId: number) {
    return chatId + ":" + messageId;
  }
  bind(input: Omit<TaskPrompt, "expires" | "busy">, now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now || (entry.workspaceId === input.workspaceId && entry.actorId === input.actorId))
        this.entries.delete(key);
    }
    if (this.entries.size >= 1000) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(this.key(input.chatId, input.messageId), { ...input, expires: now + 300_000, busy: false });
  }
  acquire(
    chatId: number,
    messageId: number,
    threadId: number | null,
    actorId: number,
    now = Date.now(),
  ): { result: "none" | "expired" | "foreign" | "busy" } | { result: "ok"; prompt: TaskPrompt } {
    const entry = this.entries.get(this.key(chatId, messageId));
    if (!entry) return { result: "none" };
    if (entry.expires <= now) {
      this.entries.delete(this.key(chatId, messageId));
      return { result: "expired" };
    }
    if (entry.actorId !== actorId || entry.threadId !== threadId) return { result: "foreign" };
    if (entry.busy) return { result: "busy" };
    entry.busy = true;
    return { result: "ok", prompt: entry };
  }
  finish(entry: TaskPrompt, complete: boolean) {
    const key = this.key(entry.chatId, entry.messageId);
    if (this.entries.get(key) !== entry) return;
    if (complete) this.entries.delete(key);
    else entry.busy = false;
  }
}
