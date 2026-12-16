import type { CrawlInput, CrawlResult } from "../contracts.js";
import { platform } from "../crawl/platforms.js";
import { generic } from "../crawl/html.js";
import { develop, type RecordAttempt } from "./develop.js";
import { lost, runSpider, type Reader } from "./sandbox.js";
import { workspace } from "./site.js";

export async function collect(
  input: CrawlInput,
  last: number,
  record: RecordAttempt,
  reader?: Reader,
): Promise<CrawlResult> {
  const { ask, ...offline } = input;
  const stored = input.rule;
  const site = workspace(input.url, reader);
  const builtIn = stored?.kind === "spider" ? undefined : platform(offline);
  let reason = "首次适配";
  let partial: CrawlResult | undefined;
  if (builtIn || stored || !ask) {
    try {
      const result = await (builtIn ??
        (stored?.kind === "spider"
          ? runSpider(offline, String(stored.code), site.get)
          : generic(offline)));
      if (stored?.kind === "spider" && result.rule.kind === "spider")
        result.rule.version = stored.version;
      if (!ask || (result.complete && !lost(last, result.jobs.length)))
        return result;
      partial = result;
      reason = result.warning || "岗位数量异常";
    } catch (e) {
      if (!ask) throw e;
      reason = (e as Error).message;
    }
    // A partly working built-in is kept during onboarding. Only a maintenance
    // task on an existing release should try to replace a platform adapter.
    if (!stored && builtIn && partial?.jobs.length) return partial;
    input.log("维护诊断 · " + reason);
  }
  try {
    const generated = await develop(input, last, record, reason, reader, site);
    if (
      partial &&
      !generated.complete &&
      partial.jobs.length >= generated.jobs.length
    )
      return partial;
    return generated;
  } catch (error) {
    if (partial) return partial;
    if (stored || builtIn || !site.cache.size) throw error;
    input.log((error as Error).message.slice(0, 230));
    try {
      input.log("交叉检查 · 复用调试快照验证常规网页结构");
      return await generic(offline, async (url) => {
        const page = await site.get(url, "html");
        if (page.html === undefined) throw Error("未找到页面正文");
        return { url: page.url, html: page.html };
      });
    } catch {
      throw error;
    }
  }
}
