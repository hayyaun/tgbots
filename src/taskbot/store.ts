import type { RequestState, Task, TaskDraft, TaskRequest, Workspace } from "./types";

export interface WorkspaceInput {
  telegram_chat_id: bigint;
  title: string;
  is_forum: boolean;
}
export interface RequestInput {
  workspace_id: string;
  source_chat_id: bigint;
  source_message_id: number;
  source_thread_id: number | null;
  requested_by_telegram_id: bigint;
  request_text: string;
}
export interface CardAddress {
  card_chat_id: bigint | null;
  card_message_id: number | null;
  card_thread_id: number | null;
}
export interface TaskStore {
  ready(): Promise<void>;
  workspace(input: WorkspaceInput): Promise<Workspace>;
  workspaceById(id: string): Promise<Workspace | null>;
  migrateWorkspace(oldChatId: bigint, input: WorkspaceInput): Promise<Workspace>;
  linkTopic(workspaceId: string, threadId: number): Promise<Workspace>;
  claimTopic(workspaceId: string, now: Date, until: Date): Promise<boolean>;
  finishTopic(workspaceId: string, lease: Date, threadId: number | null): Promise<void>;
  reserve(input: RequestInput): Promise<{ request: TaskRequest; created: boolean }>;
  request(id: string): Promise<TaskRequest | null>;
  acknowledge(id: string, messageId: number): Promise<void>;
  due(now: Date, limit: number): Promise<TaskRequest[]>;
  claim(id: string, now: Date, until: Date): Promise<TaskRequest | null>;
  finish(id: string, lease: Date, state: RequestState, errorCode?: string): Promise<boolean>;
  retry(id: string, workspaceId: string, now: Date): Promise<boolean>;
  task(id: string): Promise<Task | null>;
  taskByRequest(requestId: string): Promise<Task | null>;
  saveDraft(request: TaskRequest, lease: Date, draft: TaskDraft): Promise<Task | null>;
  card(id: string, address: CardAddress): Promise<Task>;
  complete(id: string, desired: boolean, actorId: bigint, now: Date): Promise<{ task: Task; changed: boolean }>;
  tasks(workspaceId: string, completed: boolean): Promise<Task[]>;
  failedRequests(workspaceId: string): Promise<TaskRequest[]>;
}
