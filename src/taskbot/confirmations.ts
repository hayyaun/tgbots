import { randomUUID } from "node:crypto";
interface Confirmation {
  taskId: string;
  workspaceId: string;
  actorId: number;
  expires: number;
  messageId: number | null;
}
export class DeleteConfirmations {
  private readonly entries = new Map<string, Confirmation>();
  issue(taskId: string, workspaceId: string, actorId: number, now = Date.now()): string {
    for (const [id, entry] of this.entries) if (entry.expires <= now) this.entries.delete(id);
    if (this.entries.size >= 1000) this.entries.delete(this.entries.keys().next().value!);
    const token = randomUUID();
    this.entries.set(token, { taskId, workspaceId, actorId, expires: now + 300_000, messageId: null });
    return token;
  }
  bind(token: string, messageId: number) {
    const entry = this.entries.get(token);
    if (entry) entry.messageId = messageId;
  }
  consume(
    token: string,
    workspaceId: string,
    actorId: number,
    now = Date.now(),
  ): { result: "expired" | "foreign" } | { result: "ok"; taskId: string; messageId: number } {
    const entry = this.entries.get(token);
    if (!entry) return { result: "expired" };
    if (entry.expires <= now) {
      this.entries.delete(token);
      return { result: "expired" };
    }
    if (entry.workspaceId !== workspaceId || entry.actorId !== actorId) return { result: "foreign" };
    if (entry.messageId === null) return { result: "expired" };
    this.entries.delete(token);
    return { result: "ok", taskId: entry.taskId, messageId: entry.messageId };
  }
}
