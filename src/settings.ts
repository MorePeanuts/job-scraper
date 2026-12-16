import {
  efforts,
  providerEfforts,
  minContext,
  maxContext,
  type Effort,
} from "./model-options.js";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "./db.js";
import type {
  Provider,
  CrawlSettings,
  SettingsView,
  ProfileView,
} from "./api-types.js";
import { Invalid } from "./fields.js";
import {
  activate,
  deployment,
  gatewayBase,
  withRuntime,
  type Runtime,
} from "./runtime.js";
import { ResponseStreamError } from "./ai/responses-stream.js";
import { requestJson } from "./ai/client.js";
import { resolvePublic } from "./public-network.js";

const provider = z.enum(["deepseek", "responses"]);
const version = z.number().int().nonnegative();
const aiDraft = z
  .object({
    version,
    provider,
    reasoningEffort: z.enum(efforts).optional(),
    contextLength: z
      .number()
      .int()
      .min(minContext)
      .max(maxContext)
      .nullable()
      .optional(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^\r\n]+$/),
    baseUrl: z.string().trim().max(2048).optional(),
    key: z
      .string()
      .trim()
      .max(4096)
      .regex(/^[!-~]*$/)
      .optional(),
    search: z.boolean(),
    timeoutMs: z.number().int().min(1000).max(600000),
    concurrency: z.number().int().min(1).max(32),
  })
  .strict();
const crawlDraft = z
  .object({
    version,
    workers: z.number().int().min(1).max(16),
    maxJobs: z.number().int().min(1).max(50000),
    maxPages: z.number().int().min(1).max(1000),
    delayMs: z.number().int().min(1).max(60000),
    browser: z.boolean(),
  })
  .strict();

type Override = {
  reasoningEffort?: Effort;
  contextLength?: number | null;
  model: string;
  search: boolean;
  baseUrl: string;
  encrypted?: string;
};
interface Saved {
  ai?: {
    provider: Provider;
    deepseek?: Override;
    responses?: Override;
    timeoutMs: number;
    concurrency: number;
  };
  crawl?: CrawlSettings;
}
type Row = { version: number; config: Saved };

let cached: Buffer | undefined;
function encryptionKey() {
  const secret = process.env.SETTINGS_SECRET || process.env.ADMIN_PASSWORD;
  if (!secret) throw Error("缺少配置加密凭据");
  return (cached ??= scryptSync(secret, "zhicai:api-keys:v1", 32));
}
function seal(key: string, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}
function open(data: string, aad: string) {
  try {
    const bytes = Buffer.from(data, "base64");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(),
      bytes.subarray(0, 12),
    );
    cipher.setAAD(Buffer.from(aad));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([
      cipher.update(bytes.subarray(28)),
      cipher.final(),
    ]).toString("utf8");
  } catch {
    // Fail closed after rotation. The admin can still re-enter or reset the credential.
    return undefined;
  }
}
function materialize({ ai, crawl }: Saved): Runtime {
  const value = deployment();
  if (crawl) value.crawl = crawl;
  if (!ai) return value;
  value.provider = ai.provider;
  value.timeoutMs = ai.timeoutMs;
  value.concurrency = ai.concurrency;
  for (const name of ["deepseek", "responses"] as const) {
    const profile = ai[name];
    if (!profile) continue;
    const { baseUrl, search, model, encrypted } = profile;
    const original = value[name];
    const key = encrypted
      ? open(encrypted, name + "|" + baseUrl)
      : baseUrl === original.baseUrl
        ? original.key
        : undefined;
    value[name] = {
      baseUrl,
      search,
      model,
      key,
      reasoningEffort: profile.reasoningEffort ?? original.reasoningEffort,
      contextLength:
        profile.contextLength === undefined
          ? original.contextLength
          : profile.contextLength,
    };
  }
  return value;
}
function view({ version, config }: Row): SettingsView {
  const value = materialize(config);
  function describe(name: Provider): ProfileView {
    const { baseUrl, model, search, key } = value[name];
    const url = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
    return {
      baseUrl:
        url && !url.username && !url.password && !url.search && !url.hash
          ? baseUrl
          : "",
      model,
      search,
      reasoningEffort: value[name].reasoningEffort,
      contextLength: value[name].contextLength,
      hasKey: !!key,
      customKey: !!config.ai?.[name]?.encrypted,
    };
  }
  return {
    version,
    aiCustomized: !!config.ai,
    crawlCustomized: !!config.crawl,
    crawl: value.crawl,
    ai: {
      provider: value.provider,
      timeoutMs: value.timeoutMs,
      concurrency: value.concurrency,
      deepseek: describe("deepseek"),
      responses: describe("responses"),
    },
  };
}
async function read(version?: number): Promise<Row> {
  const row = (await db.query<Row>("select version,config from admin_settings"))
    .rows[0];
  if (version !== undefined && version !== row.version)
    throw new Invalid("其他页面已更新配置，请重新载入设置页后重试");
  return row;
}
async function save(row: Row) {
  const result = await db.query<Row>(
    "update admin_settings set config=$1,version=version+1 where version=$2 returning config,version",
    [row.config, row.version],
  );
  if (!result.rowCount)
    throw new Invalid("其他页面已更新配置，请重新载入设置页后重试");
  const saved = result.rows[0];
  activate(materialize(saved.config));
  return view(saved);
}
async function draft(body: unknown) {
  const parsed = aiDraft.safeParse(body);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === "contextLength"))
      throw new Invalid(
        `上下文长度请填写 ${minContext} 至 ${maxContext} 之间的整数，或留空`,
      );
    throw new Invalid("请检查 AI 服务配置的字段和取值");
  }
  const {
    version,
    provider: name,
    model,
    key,
    search,
    timeoutMs,
    concurrency,
    baseUrl: address,
    reasoningEffort: effort,
    contextLength: length,
  } = parsed.data;
  const row = await read(version);
  const old = materialize(row.config)[name];
  const reasoningEffort = effort ?? old.reasoningEffort;
  const contextLength = length === undefined ? old.contextLength : length;
  if (!providerEfforts[name].includes(reasoningEffort))
    throw new Invalid("该服务不支持所选的推理强度");
  if (name === "deepseek" && contextLength !== null)
    throw new Invalid("DeepSeek 官方接口的上下文长度由服务端决定");
  const baseUrl =
    name === "deepseek" ? old.baseUrl : gatewayBase(address || "");
  if (name === "responses") {
    if (!URL.canParse(baseUrl))
      throw new Invalid("请填写有效的 Responses API 地址");
    const url = new URL(baseUrl);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      baseUrl.includes("\\") ||
      !/^https?:\/\//i.test(baseUrl)
    )
      throw new Invalid("API 地址不能包含用户名、密码、查询参数或片段");
    // A private gateway may be explicitly trusted by the deployment operator only.
    if (baseUrl !== deployment().responses.baseUrl) {
      if (url.protocol !== "https:")
        throw new Invalid("后台新增网关请使用公网 HTTPS 地址");
      try {
        await resolvePublic(url.hostname);
      } catch {
        throw new Invalid(
          "无法确认公网地址，请检查域名。内网网关请在部署环境中指定。",
        );
      }
    }
  }
  if (!key && baseUrl !== old.baseUrl)
    throw new Invalid("网关地址已更改，请重新输入该网关的 API 密钥");
  if (!key && !old.key) throw new Invalid("请填写 API 密钥");
  const encrypted = key
    ? seal(key, name + "|" + baseUrl)
    : row.config.ai?.[name]?.encrypted;
  row.config.ai = {
    ...row.config.ai,
    provider: name,
    timeoutMs,
    concurrency,
    [name]: {
      baseUrl,
      model,
      search,
      encrypted,
      reasoningEffort,
      contextLength,
    },
  };
  return row;
}

export async function settingsRoutes(app: FastifyInstance) {
  activate(materialize((await read()).config));
  app.get("/api/settings", async () => view(await read()));
  app.put("/api/settings/ai", async (r) => save(await draft(r.body)));
  app.put("/api/settings/crawl", async (r) => {
    const { version, ...crawl } = crawlDraft.parse(r.body);
    const row = await read(version);
    row.config.crawl = crawl;
    return save(row);
  });
  app.post("/api/settings/reset", async (r) => {
    const data = z
      .object({ version, group: z.enum(["ai", "crawl"]) })
      .parse(r.body);
    const row = await read(data.version);
    delete row.config[data.group];
    return save(row);
  });
  app.post("/api/settings/test", async (r) => {
    const row = await draft(r.body);
    const started = Date.now();
    try {
      const result = await withRuntime(materialize(row.config), () =>
        requestJson('仅返回 JSON 对象 {"ok":true}'),
      );
      if (!z.object({ ok: z.literal(true) }).safeParse(result).success)
        throw new Invalid("服务已响应，但未返回预期的 JSON 对象");
    } catch (e) {
      if (e instanceof Invalid) throw e;
      if (e instanceof ResponseStreamError) throw new Invalid(e.message);
      const code =
        e instanceof Error
          ? e.message.match(/^AI 请求失败 HTTP (\d{3})$/)?.[1]
          : undefined;
      if (code)
        throw new Invalid(
          "服务返回 HTTP " +
            code +
            ({
              400: "，请检查网关日志，确认请求格式、模型和推理强度是否受支持",
              401: "，请检查密钥",
              403: "，请检查授权",
              404: "，请检查地址与模型",
              429: "，请检查限额或稍后再试",
            }[code] || "，请检查服务配置"),
        );
      if (e instanceof Error && e.name === "TimeoutError")
        throw new Invalid("连接超时，请检查网络或调整超时时间");
      throw new Invalid("连接测试失败，请检查网关地址、模型及 JSON 响应格式");
    }
    return { elapsedMs: Date.now() - started };
  });
}
