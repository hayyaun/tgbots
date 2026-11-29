export function taskbotConfig(env: NodeJS.ProcessEnv = process.env) {
  const apiKey = env.TASKBOT_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  const model = env.TASKBOT_OPENAI_MODEL?.trim();
  if (!apiKey) throw new Error("TASKBOT_OPENAI_API_KEY or OPENAI_API_KEY is required for TaskouBot");
  if (!model) throw new Error("TASKBOT_OPENAI_MODEL is required for TaskouBot");
  return { apiKey, model };
}
