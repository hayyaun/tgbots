import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConfig, Context } from "grammy";
const boundary = vi.hoisted(() => ({
  calls: [] as { method: string; payload: Record<string, unknown> }[],
  configs: [] as BotConfig<Context>[],
  ready: vi.fn(),
  stop: vi.fn(),
  run: vi.fn(),
}));
vi.mock("dotenv", () => ({ configDotenv: vi.fn() }));
vi.mock("@grammyjs/runner", () => ({ run: boundary.run }));
vi.mock("../src/taskbot/prisma-store", async () => {
  const { MemoryTaskStore } = await import("./support/taskbot-store");
  return {
    PrismaTaskStore: class extends MemoryTaskStore {
      ready = boundary.ready;
    },
  };
});
vi.mock("grammy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("grammy")>();
  return {
    ...actual,
    Bot: class extends actual.Bot {
      constructor(token: string, config?: BotConfig<Context>) {
        super(token, config);
        boundary.configs.push(config ?? {});
        this.api.config.use(async (_previous, method, payload) => {
          boundary.calls.push({ method, payload: payload as Record<string, unknown> });
          if (method === "getMe")
            return { ok: true, result: { id: 42, first_name: "تسکو", username: "TaskouBot", is_bot: true } } as never;
          if (method === "setMyCommands") return { ok: true, result: true } as never;
          throw new Error("Unexpected API call: " + method);
        });
      }
    },
  };
});
import taskbot from "../src/taskbot";
import { TaskWorker } from "../src/taskbot/service";

beforeEach(() => {
  boundary.calls.length = 0;
  boundary.configs.length = 0;
  boundary.ready.mockResolvedValue(undefined);
  boundary.stop.mockResolvedValue(undefined);
  boundary.run.mockReturnValue({ stop: boundary.stop });
  vi.stubEnv("TASKBOT_OPENAI_API_KEY", "test-only");
  vi.stubEnv("TASKBOT_OPENAI_MODEL", "gpt-6-luna");
  vi.stubEnv("ADMIN_USER_ID", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("TaskouBot startup and supported lifecycle", () => {
  it.each(["1", "60", "bad", "-1"])("starts with bounded API and polling timeouts (%s)", async (timeout) => {
    vi.stubEnv("POLLING_TIMEOUT", timeout);
    const bot = await taskbot.startBot("42:TEST_ONLY", undefined);
    try {
      expect(boundary.ready).toHaveBeenCalledTimes(1);
      expect(boundary.configs[0].client?.timeoutSeconds).toBe(15);
      expect(boundary.run).toHaveBeenCalledWith(bot, {
        runner: {
          fetch: {
            allowed_updates: ["message", "callback_query", "my_chat_member"],
            timeout: timeout === "60" ? 10 : 1,
          },
        },
      });
      const registration = boundary.calls.find((call) => call.method === "setMyCommands")!;
      expect(registration.payload.commands).toHaveLength(10);
      for (const command of registration.payload.commands as { description: string }[])
        expect(command.description).toMatch(/[آ-ی]/);
      expect(boundary.calls.filter((c) => c.method === "getMe")).toHaveLength(1);
    } finally {
      await taskbot.stopBot(bot);
    }
    expect(boundary.stop).toHaveBeenCalledTimes(1);
    await taskbot.stopBot(bot);
    expect(boundary.stop).toHaveBeenCalledTimes(1);
  });
  it("fails before polling when the approved migration is missing", async () => {
    boundary.ready.mockRejectedValueOnce(new Error("tables not installed"));
    await expect(taskbot.startBot("42:TEST_ONLY", undefined)).rejects.toThrow("tables not installed");
    expect(boundary.run).not.toHaveBeenCalled();
    expect(boundary.calls).toHaveLength(0);
  });
  it("requires task AI configuration only when this bot starts", async () => {
    vi.stubEnv("TASKBOT_OPENAI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    await expect(taskbot.startBot("42:TEST_ONLY", undefined)).rejects.toThrow("TASKBOT_OPENAI_API_KEY");
    expect(boundary.ready).not.toHaveBeenCalled();
    expect(boundary.run).not.toHaveBeenCalled();
  });
  it("always stops the worker if polling shutdown fails", async () => {
    const stopWorker = vi.spyOn(TaskWorker.prototype, "stop");
    const bot = await taskbot.startBot("42:TEST_ONLY", undefined);
    boundary.stop.mockRejectedValueOnce(new Error("polling stop failed"));
    await expect(taskbot.stopBot(bot)).rejects.toThrow("polling stop failed");
    expect(stopWorker).toHaveBeenCalledTimes(1);
  });
});
