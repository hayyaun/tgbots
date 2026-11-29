export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type RequestState = "pending" | "processing" | "completed" | "failed" | "ignored";

export interface TaskDraft {
  title: string;
  description: string;
  priority: TaskPriority;
}

export interface Workspace {
  id: string;
  telegram_chat_id: bigint;
  title: string;
  is_forum: boolean;
  tasks_thread_id: number | null;
  topic_lease_until: Date | null;
}

export interface TaskRequest {
  id: string;
  workspace_id: string;
  source_chat_id: bigint;
  source_message_id: number;
  source_thread_id: number | null;
  requested_by_telegram_id: bigint;
  request_text: string;
  state: RequestState;
  lease_until: Date | null;
  attempts: number;
  error_code: string | null;
  acknowledgement_message_id: number | null;
}

export interface Task extends TaskDraft {
  id: string;
  workspace_id: string;
  request_id: string;
  completed: boolean;
  completed_by_telegram_id: bigint | null;
  completed_at: Date | null;
  card_chat_id: bigint | null;
  card_message_id: number | null;
  card_thread_id: number | null;
}

export type TaskAnalysis = { kind: "task"; task: TaskDraft } | { kind: "not_task"; task: null };
