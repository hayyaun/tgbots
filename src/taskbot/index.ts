import { configDotenv } from "dotenv";
import { Bot } from "grammy";
import { run, type RunnerHandle } from "@grammyjs/runner";
import { prisma } from "../db";
import log from "../log";
import { createAdminNotifier } from "../utils/bot";
import { createOpenAITaskAnalyzer } from "./ai";
import { taskbotConfig } from "./config";
import { setupTaskHandlers } from "./controller";
import { PrismaTaskStore } from "./prisma-store";
import { TaskService, TaskWorker } from "./service";
import { strings } from "./strings";
import { BotTaskTelegram } from "./telegram";

configDotenv();
const active = new WeakMap<Bot, { runner: RunnerHandle; worker: TaskWorker }>();

async function startBot(token: string, agent: unknown) {
  const config = taskbotConfig();
  const store = new PrismaTaskStore(prisma);
  await store.ready();
  const bot = new Bot(token, { client: { timeoutSeconds: 15, baseFetchConfig: { agent } } });
  const report = (code: string, metadata: { requestId?: string; taskId?: string }) => {
    log.error("TaskouBot > " + code, metadata);
  };
  const service = new TaskService(
    store,
    new BotTaskTelegram(bot),
    createOpenAITaskAnalyzer(config.apiKey, config.model, (usage) => {
      log.info("TaskouBot > AI usage", { model: config.model, ...usage });
    }),
    report,
  );
  const worker = new TaskWorker(service, report);
  setupTaskHandlers(bot, service, worker);
  bot.catch((error) => {
    log.error("TaskouBot > Update failed", {
      updateId: error.ctx.update.update_id,
      errorName: error.error instanceof Error ? error.error.name : "UnknownError",
    });
  });
  await bot.api.setMyCommands([
    { command: "start", description: strings.commands.start },
    { command: "task", description: strings.commands.task },
    { command: "tasks", description: strings.commands.tasks },
    { command: "settaskstopic", description: strings.commands.topic },
    { command: "help", description: strings.commands.help },
    { command: "assign", description: strings.commands.assign },
    { command: "unassign", description: strings.commands.unassign },
    { command: "due", description: strings.commands.due },
    { command: "status", description: strings.commands.status },
    { command: "timezone", description: strings.commands.timezone },
  ]);
  await bot.init();
  const pollingTimeout = parseInt(process.env.POLLING_TIMEOUT || "1", 10);
  const runner = run(bot, {
    runner: {
      fetch: {
        allowed_updates: ["message", "callback_query", "my_chat_member"],
        timeout: Number.isFinite(pollingTimeout) && pollingTimeout >= 0 ? Math.min(pollingTimeout, 10) : 1,
      },
    },
  });
  active.set(bot, { runner, worker });
  worker.start();
  const adminId = process.env.ADMIN_USER_ID ? Number(process.env.ADMIN_USER_ID) : undefined;
  void createAdminNotifier(bot, strings.title, adminId)(strings.online).catch(() => {});
  return bot;
}

async function stopBot(bot: Bot) {
  const resources = active.get(bot);
  if (!resources) return;
  active.delete(bot);
  try {
    await resources.runner.stop();
  } finally {
    await resources.worker.stop();
  }
}

export default { startBot, stopBot };
