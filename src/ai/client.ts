import { readResponsesStream } from "./responses-stream.js";
import { instructions, assertContext } from "./context.js";
import { setTimeout as wait } from "node:timers/promises";
import type { Ask } from "../contracts.js";

import { Agent, fetch as gatewayFetch } from "undici";
import { safeLookup, resolvePublic } from "../public-network.js";
import { runtime, deployed, deployment } from "../runtime.js";

const gateway = new Agent({ connect: { lookup: safeLookup } });
function config() {
  const settings = runtime();
  const { provider } = settings;
  const { model, key, baseUrl, reasoningEffort } = settings[provider];
  const endpoint =
    baseUrl + (provider === "deepseek" ? "/chat/completions" : "/responses");
  const configured = Boolean(
    key && model && URL.canParse(endpoint) && /^https?:\/\//i.test(endpoint),
  );
  return { provider, model, configured, key, endpoint, reasoningEffort };
}

export function aiStatus() {
  const { configured, provider, model } = config();
  return { configured, provider, model };
}

// Bound total in-flight calls even when many companies reach enrichment at once.
let active = 0;
const waiting: Array<() => void> = [];
function drain() {
  while (active < deployed().concurrency && waiting.length) {
    active++;
    waiting.shift()!();
  }
}
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => {
    waiting.push(resolve);
    drain();
  });
  try {
    return await fn();
  } finally {
    active--;
    drain();
  }
}

async function post(url: string, body: object, key: string): Promise<unknown> {
  return limited(async () => {
    for (let attempt = 0; ; attempt++) {
      const restricted =
        runtime().provider === "responses" &&
        runtime().responses.baseUrl !== deployment().responses.baseUrl;
      if (restricted) await resolvePublic(new URL(url).hostname);
      const init = {
        method: "POST",
        redirect: "error" as const,
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + key,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(runtime().timeoutMs),
      };
      const r = restricted
        ? await gatewayFetch(url, { ...init, dispatcher: gateway })
        : await fetch(url, init);
      if (r.ok) {
        if (
          runtime().provider === "responses" &&
          r.body &&
          r.headers
            .get("content-type")
            ?.toLowerCase()
            .includes("text/event-stream")
        )
          return await readResponsesStream(r.body);
        return await r.json();
      }
      await r.body?.cancel();
      // Brief shared gateway interruptions should not exhaust an entire queue.
      // Only retry explicit HTTP errors, never a stream already in progress.
      const transient = r.status === 429 || r.status === 503;
      if (
        attempt < (transient ? 4 : 1) &&
        (r.status === 429 || r.status >= 500)
      ) {
        const retryAfter = Number(r.headers.get("retry-after"));
        const delay =
          retryAfter > 0 ? Math.min(retryAfter, 60) : [2, 8, 20, 35][attempt];
        await wait(delay * 1000 + Math.floor(Math.random() * 500));
        continue;
      }
      // Never copy a gateway response body into a log or a task error.
      throw new Error("AI 请求失败 HTTP " + r.status);
    }
  });
}

type Completion = {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  output_text?: string;
  output?: { type: string; content?: { type: string; text?: string }[] }[];
  status?: string;
};

export async function requestJson(
  prompt: string,
  searchWeb = false,
): Promise<unknown> {
  const { provider, model, configured, endpoint, key, reasoningEffort } =
    config();
  if (!configured || !endpoint || !key)
    throw new Error("AI 配置不完整，请检查供应商、地址、密钥及模型");
  assertContext(prompt);
  const body =
    provider === "deepseek"
      ? {
          model,
          ...(reasoningEffort === "auto"
            ? {}
            : reasoningEffort === "none"
              ? { thinking: { type: "disabled" } }
              : {
                  thinking: { type: "enabled" },
                  reasoning_effort: reasoningEffort,
                }),
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: prompt },
          ],
        }
      : {
          model,
          instructions,
          input: [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: prompt }],
            },
          ],
          stream: true,
          store: false,
          ...(reasoningEffort === "auto"
            ? {}
            : { reasoning: { effort: reasoningEffort } }),
          ...(searchWeb ? { tools: [{ type: "web_search" }] } : {}),
        };
  const data = (await post(endpoint, body, key)) as Completion;
  if (
    data.status === "incomplete" ||
    data.choices?.[0]?.finish_reason === "length"
  )
    throw new Error("AI 输出被截断");
  const raw =
    provider === "deepseek"
      ? data.choices?.[0]?.message?.content
      : data.output_text ||
        data.output
          ?.filter((item) => item.type === "message")
          .flatMap((item) => item.content || [])
          .filter((c) => c.type === "output_text")
          .map((c) => c.text)
          .join("");
  if (!raw || typeof raw !== "string") throw new Error("AI 没有返回文本");
  try {
    const parsed = JSON.parse(
      raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""),
    );
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    /* Do not log the model reply. */
  }
  throw new Error("AI 未返回有效 JSON 对象或数组");
}

export const ask: Ask = (prompt) => requestJson(prompt);

export async function deepseekSearch(query: string) {
  const { provider, configured, key } = config();
  if (
    provider !== "deepseek" ||
    !configured ||
    !key ||
    !runtime().deepseek.search
  )
    return [];
  const data = (await post(
    runtime().deepseek.baseUrl + "/v1/tools/search",
    { query, count: 6 },
    key,
  )) as {
    results?: {
      title: string;
      url: string;
      summary?: string;
      snippet?: string;
    }[];
  };
  return (data.results ?? [])
    .filter(
      (row) => typeof row.url === "string" && typeof row.title === "string",
    )
    .map((row) => ({
      url: row.url,
      title: row.title,
      text: (row.summary || row.snippet || "").slice(0, 650),
    }));
}
