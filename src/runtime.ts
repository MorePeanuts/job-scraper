import {
  providerEfforts,
  minContext,
  maxContext,
  type Effort,
} from "./model-options.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { CrawlSettings, Provider } from "./api-types.js";

export interface Profile {
  reasoningEffort: Effort;
  contextLength: number | null;
  model: string;
  baseUrl: string;
  search: boolean;
  key?: string;
}
export interface Runtime {
  provider: Provider;
  deepseek: Profile;
  responses: Profile;
  timeoutMs: number;
  concurrency: number;
  crawl: CrawlSettings;
}

export function gatewayBase(value: string) {
  return value
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/responses$/, "")
    .replace(/\/+$/, "");
}

export function deployment(): Runtime {
  const env = process.env;
  function integer(key: string, fallback: number, max: number) {
    const n = Number(env[key]);
    return Number.isSafeInteger(n) && n > 0 ? Math.min(max, n) : fallback;
  }
  const context = Number(env.RESPONSES_CONTEXT_LENGTH);
  function effort(
    provider: Provider,
    input: string | undefined,
    fallback: Effort,
  ): Effort {
    const choice = input?.trim() as Effort;
    return providerEfforts[provider].includes(choice) ? choice : fallback;
  }
  return {
    provider: env.AI_PROVIDER === "responses" ? "responses" : "deepseek",
    deepseek: {
      reasoningEffort: effort(
        "deepseek",
        env.DEEPSEEK_REASONING_EFFORT,
        "none",
      ),
      contextLength: null,
      model: env.DEEPSEEK_MODEL?.trim() || "deepseek-flash",
      search: env.AI_SEARCH !== "false",
      key: env.DEEPSEEK_API_KEY?.trim(),
      baseUrl: "https://api.deepseek.com",
    },
    responses: {
      reasoningEffort: effort(
        "responses",
        env.RESPONSES_REASONING_EFFORT,
        "auto",
      ),
      contextLength:
        Number.isSafeInteger(context) &&
        context >= minContext &&
        context <= maxContext
          ? context
          : null,
      model: env.RESPONSES_MODEL?.trim() || "",
      search: env.RESPONSES_WEB_SEARCH === "true",
      key: env.RESPONSES_API_KEY?.trim(),
      baseUrl: gatewayBase(env.RESPONSES_BASE_URL || ""),
    },
    timeoutMs: integer("AI_TIMEOUT_MS", 90000, 600000),
    concurrency: integer("AI_CONCURRENCY", 3, 32),
    crawl: {
      workers: integer("WORKERS", 3, 16),
      maxJobs: integer("MAX_JOBS_PER_SOURCE", 5000, 50000),
      maxPages: integer("MAX_CRAWL_PAGES", 100, 1000),
      delayMs: integer("CRAWL_DELAY_MS", 350, 60000),
      browser: env.CRAWL_BROWSER !== "false",
    },
  };
}

// One snapshot per company. An admin's connection test gets an isolated draft.
const scope = new AsyncLocalStorage<Runtime>();
let live: Runtime | undefined;
export const deployed = () => live ?? deployment();
export const runtime = () => scope.getStore() ?? deployed();
export const withRuntime = <T>(value: Runtime, fn: () => T) =>
  scope.run(value, fn);
export function activate(value: Runtime) {
  live = value;
}
