import { resolvePublic, safeLookup } from "../public-network.js";
import { runtime } from "../runtime.js";
import { setTimeout as sleep } from "node:timers/promises";
import { EnvHttpProxyAgent, fetch as request } from "undici";
import robotsParser from "robots-parser";

const agent = "ZhicaiBot";
const maxBytes = 8 * 1024 * 1024;
const next = new Map<string, number>();
// An explicitly configured HTTP(S) proxy is trusted infrastructure. It must
// enforce the same public-only egress policy on its side of the tunnel.
const dispatcher = new EnvHttpProxyAgent({
  connect: { lookup: safeLookup },
  connections: 3,
});

export function webUrl(url: string, base?: string) {
  const u = new URL(url, base);
  if (
    !/^https?:$/.test(u.protocol) ||
    u.port ||
    u.username ||
    u.password ||
    /(^|\.)(localhost|local|internal)\.?$/i.test(u.hostname)
  )
    throw new Error("仅允许公网 HTTP(S) 标准端口，无用户信息");
  return u;
}

async function download(u: URL, ms: number, body?: string) {
  const start = Math.max(Date.now(), next.get(u.hostname) ?? 0);
  next.set(u.hostname, start + ms);
  if (start > Date.now()) await sleep(start - Date.now());
  const response = await request(u, {
    dispatcher,
    redirect: "manual",
    headers: {
      "user-agent": agent + "/1.0",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { method: "POST", body } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const buffer of response.body) {
      size += buffer.length;
      if (size > maxBytes) throw new Error("网页响应超过 8 MiB");
      chunks.push(buffer);
    }
  }
  const result = new Response(size ? Buffer.concat(chunks) : null, {
    status: response.status,
    headers: {
      "content-type":
        response.headers.get("content-type") ?? "application/octet-stream",
    },
  });
  const location = response.headers.get("location");
  if (location) result.headers.set("location", location);
  Object.defineProperty(result, "url", { value: u.href });
  return result;
}

type Robots = ReturnType<typeof robotsParser>;
const policies = new Map<string, { expires: number; rules: Promise<Robots> }>();

async function policy(origin: string) {
  const entry = policies.get(origin);
  if (entry && entry.expires > Date.now()) return entry.rules;
  const rules = (async () => {
    let u = new URL("/robots.txt", origin);
    for (let count = 0; count < 5; count++) {
      await resolvePublic(u.hostname);
      const res = await download(u, runtime().crawl.delayMs);
      if (res.status >= 500 || [401, 403, 429].includes(res.status))
        throw new Error("robots.txt 暂不可用 HTTP " + res.status);
      const redirect = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && redirect) {
        u = webUrl(redirect, u.href);
        continue;
      }
      const body = res.ok ? await res.text() : "";
      return robotsParser(
        origin + "/robots.txt",
        /^\s*</.test(body) ? "" : body,
      );
    }
    throw new Error("robots.txt 重定向过多");
  })();
  policies.set(origin, { expires: Date.now() + 3600000, rules });
  rules.catch(() => policies.delete(origin));
  return rules;
}

export async function publicFetch(url: string): Promise<Response> {
  let u = webUrl(url);
  for (let count = 0; count < 6; count++) {
    await resolvePublic(u.hostname);
    const rules = await policy(u.origin);
    if (rules.isAllowed(u.href, agent) === false)
      throw new Error("站点 robots.txt 不允许采集该路径");
    const ms = Math.max(
      runtime().crawl.delayMs,
      (rules.getCrawlDelay(agent) || 0) * 1000,
    );
    if (ms > 60000) throw new Error("站点抓取间隔超过 60 秒，请人工确认");
    const res = await download(u, ms);
    const redirect = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && redirect) {
      u = webUrl(redirect, u.href);
      continue;
    }
    return res;
  }
  throw new Error("重定向过多");
}

export async function read(url: string) {
  const response = await publicFetch(url);
  if (!response.ok)
    throw new Error("HTTP " + response.status + " · " + new URL(url).hostname);
  return response;
}

// Only a pre-defined read-only directory query can use POST. Never replay a
// browser or model-supplied method, URL, request body, cookie or redirect.
export async function copperPage(
  menuCode: "M000510" | "M000476",
  page: number,
) {
  const u = webUrl("https://www.jxcc.com/cebest-cms/cus/search");
  await resolvePublic(u.hostname);
  const rules = await policy(u.origin);
  if (rules.isAllowed(u.href, agent) === false)
    throw Error("站点不允许读取该目录");
  const ms = Math.max(
    runtime().crawl.delayMs,
    (rules.getCrawlDelay(agent) || 0) * 1000,
  );
  if (ms > 60000) throw Error("站点间隔需人工确认");
  const r = await download(
    u,
    ms,
    JSON.stringify({
      limit: 10,
      menuCode,
      page,
      searchCondition: "",
      setting: 0,
      sign: "",
      sort: "",
    }),
  );
  if (!r.ok) throw Error("列表查询 HTTP " + r.status);
  return r.json();
}
