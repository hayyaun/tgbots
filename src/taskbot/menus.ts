import { randomUUID } from "node:crypto";
import type { TaskPriority, TaskStatus } from "./types";

export interface TaskCardMenu {
  token: string;
  taskId: string;
  workspaceId: string;
  kind: "status" | "priority";
  expires: number;
}
export type TaskMenuChoice =
  | { kind: "status"; value: TaskStatus }
  | { kind: "priority"; value: TaskPriority }
  | { kind: "cancel" };
export class TaskCardMenus {
  private readonly entries = new Map<string, TaskCardMenu>();
  private readonly tasks = new Map<string, string>();
  issue(taskId: string, workspaceId: string, kind: TaskCardMenu["kind"], now = Date.now()): TaskCardMenu {
    this.closeTask(taskId);
    for (const entry of this.entries.values()) if (entry.expires <= now) this.closeTask(entry.taskId);
    if (this.entries.size >= 1000) this.closeTask(this.entries.values().next().value!.taskId);
    const menu = { taskId, workspaceId, kind, token: randomUUID(), expires: now + 300_000 };
    this.entries.set(menu.token, menu);
    this.tasks.set(taskId, menu.token);
    return menu;
  }
  peek(token: string): TaskCardMenu | undefined {
    return this.entries.get(token);
  }
  closeTask(taskId: string): boolean {
    const token = this.tasks.get(taskId);
    if (!token) return false;
    this.entries.delete(token);
    this.tasks.delete(taskId);
    return true;
  }
}
