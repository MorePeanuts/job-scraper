import { load } from "cheerio";
import { read, webUrl } from "../crawl/http.js";
import { fetchHtml } from "../crawl/html.js";
import { render } from "../crawl/browser.js";
import type { Reader, Snapshot } from "./sandbox.js";
import { maxPages, maxJobs } from "../crawl/platforms.js";

export function workspace(start: string, reader?: Reader) {
  const cache = new Map<string, Snapshot>(),
    observations: string[] = [];
  let budget = 0,
    bytes = 0;
  const get: Reader = async (url, kind) => {
    const target = webUrl(url, start);
    if (target.origin !== webUrl(start).origin)
      throw Error("调试只允许同站公开读取");
    const key = kind + target.href;
    const hit = cache.get(key);
    if (hit) return hit;
    if (++budget > maxJobs() + maxPages() + 5) throw Error("超过读取上限");
    let snap: Snapshot;
    if (reader) snap = await reader(target.href, kind);
    else if (kind === "json") {
      const res = await read(target.href);
      snap = { url: res.url, json: await res.json() };
    } else if (kind === "render") {
      const orig = await get(target.href, "html");
      snap = {
        url: orig.url,
        html: await render(orig.url, orig.html!, [], observations),
      };
    } else snap = await fetchHtml(target.href);
    if (webUrl(snap.url).origin !== target.origin)
      throw Error("入口已重定向到其他站点，请重新核实");
    bytes += (snap.html ?? JSON.stringify(snap.json)).length;
    if (bytes > 64000000) throw Error("调试样本总量超限");
    cache.set(key, snap);
    return snap;
  };
  return { get, observations, cache };
}
export function excerpt(snapshot: Snapshot) {
  if (snapshot.html == null) {
    // Only expose structure plus a few example job fields, never credentials.
    const pick = (value: unknown, depth = 0): unknown => {
      if (depth > 6) return null;
      if (Array.isArray(value))
        return value.slice(0, 1).map((v) => pick(v, depth + 1));
      if (!value || typeof value !== "object") return typeof value;
      return Object.fromEntries(
        Object.entries(value)
          .slice(0, 50)
          .filter(
            ([k]) =>
              !/token|secret|key|auth|cookie|email|phone|mobile|sign/i.test(k),
          )
          .map(([k, v]) => [
            k,
            typeof v === "string" &&
            /^(jobName|title|positionName|jobTitle)$/.test(k)
              ? v.slice(0, 80)
              : pick(v, depth + 1),
          ]),
      );
    };
    return JSON.stringify(pick(snapshot.json)).slice(0, 3000);
  }
  const $ = load(snapshot.html);
  $(
    "script,style,svg,iframe,input,textarea,select,noscript,template,.s-sim-grid,.related-jobs,.similar-jobs,[class*=recommend]",
  ).remove();
  $("*").each((_, el) => {
    for (const k of Object.keys($(el).attr() || {})) {
      if (
        !/^(class|id|title|href|datetime|rel|data-(?:id|jobid|positionid))$/.test(
          k,
        )
      )
        $(el).removeAttr(k);
    }
    const href = $(el).attr("href");
    if (
      href &&
      /javascript:|token=|auth=|secret=|signature=|session=/i.test(href)
    )
      $(el).removeAttr("href");
  });
  const source = ($("body").html() || "").replace(/\s+/g, " ");
  const anchors = $("a[href]")
    .filter((_, e) => /招聘|职位|岗位|下一页|下页|^2$/.test($(e).text().trim()))
    .slice(0, 12)
    .map((_, e) => $(e).text().trim().slice(0, 30) + " " + $(e).attr("href"))
    .get();
  return [
    $("title").text(),
    anchors.join(" | ").slice(0, 900),
    source.length > 13500
      ? source.slice(0, 10600) + " … " + source.slice(-2800)
      : source,
  ].join("\n");
}
