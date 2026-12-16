import type { CrawlInput, CrawlResult } from "../contracts.js";
import { platform } from "../crawl/platforms.js";
import { generic } from "../crawl/html.js";
import { develop, type RecordAttempt } from "./develop.js";
import { lost, runSpider } from "./sandbox.js";
import { workspace } from "./site.js";

export async function collect(
  input: CrawlInput,
  last: number,
  record: RecordAttempt,
): Promise<CrawlResult> {
  const { ask, ...offline } = input;
  const stored = input.rule;
  const builtIn = platform(offline);
  let reason = "首次适配";
  let partial: CrawlResult | undefined;
  if (builtIn || stored || !ask) {
    try {
      const result = await (builtIn ??
        (stored?.kind === "spider"
          ? runSpider(offline, String(stored.code), workspace(input.url).get)
          : generic(offline)));
      if (!ask || (result.complete && !lost(last, result.jobs.length)))
        return result;
      partial = result;
      reason = result.warning || "岗位数量异常";
    } catch (e) {
      if (!ask) throw e;
      reason = (e as Error).message;
    }
    if (builtIn && partial?.jobs.length) return partial;
    input.log("维护诊断 · " + reason);
  }
  try {
    const generated = await develop(input, last, record, reason);
    if (
      partial &&
      !generated.complete &&
      partial.jobs.length >= generated.jobs.length
    )
      return partial;
    return generated;
  } catch (error) {
    if (partial) return partial;
    if (stored || builtIn) throw error;
    input.log((error as Error).message.slice(0, 230));
    try {
      return await generic(offline);
    } catch {
      throw error;
    }
  }
}
