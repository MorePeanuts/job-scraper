import { summaryOnly } from "../fields.js";
import { getQuickJS } from "quickjs-emscripten";
import { load, type CheerioAPI } from "cheerio";
import { z } from "zod";
import { webUrl } from "../crawl/http.js";
import { validSelector } from "../crawl/program.js";
import { plainText, maxJobs, maxPages } from "../crawl/platforms.js";
import { blockedPosting, splitNotice } from "../crawl/announcements.js";
import type { CrawlInput, CrawlResult, RawJob } from "../contracts.js";

export type Snapshot = { url: string; html?: string; json?: unknown };
export type Reader = (
  url: string,
  kind: "html" | "render" | "json",
) => Promise<Snapshot>;
const command = z.object({
  url: z.string().min(1).max(2048),
  kind: z.enum(["html", "render", "json"]),
});
const item = z.object({
  title: z.string().trim().min(2).max(140),
  url: z.string().min(1).max(2048),
  text: z.string().trim().min(12).max(60000),
  id: z.union([z.string().max(2048), z.number()]).optional(),
  fields: z
    .partialRecord(
      z.enum([
        "地点",
        "岗位职责",
        "任职要求",
        "工作类型",
        "发布时间",
        "截止时间",
        "学历",
      ]),
      z.string().max(32000),
    )
    .optional(),
});
const output = z.object({
  jobs: z.array(item),
  total: z.number().int().nonnegative().nullish(),
  complete: z.boolean(),
  warning: z.string().max(200).optional(),
});
const normalize = (s: string) =>
  s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
const sdk = `
class Element {
 constructor(id,url){this.id=id;this.url=url}
 all(css){return JSON.parse(dom(this.id,"all",css,"")).map(id=>new Element(id,this.url))}
 text(css=""){return dom(this.id,"text",css,"")}
 body(css=""){return dom(this.id,"body",css,"")}
 attr(css,key){return dom(this.id,"attr",css,key)}
 link(css=""){return dom(this.id,"link",css,"href")}
}
function* page(url,render=false){const r=yield {url,kind:render?"render":"html"};return new Element(r.id,r.url)}
function* json(url){return yield {url,kind:"json"}}
`;
export function lost(last: number, count: number) {
  return last > 0 && (!count || (last >= 10 && count < last / 2));
}

// A fresh WASM heap per trial. Only plain strings and opaque DOM handles cross
// the boundary. All I/O is driven by validated yields outside the interpreter.
export async function runSpider(
  input: CrawlInput,
  code: string,
  read: Reader,
): Promise<CrawlResult> {
  if (code.length > 16000 || !/^\s*function\s*\*\s*crawl\s*\(/.test(code))
    throw Error("需要 function* crawl(start) 源码");
  const mod = await getQuickJS();
  const vm = mod.newContext();
  vm.runtime.setMemoryLimit(48 * 1024 * 1024);
  vm.runtime.setMaxStackSize(512 * 1024);
  const nodes = new Map<number, { el: ReturnType<CheerioAPI>; url: string }>();
  let seq = 0,
    ops = 0,
    remaining = 4500,
    until = 0,
    bytes = 0;
  vm.runtime.setInterruptHandler(() => Date.now() > until);
  const register = (el: ReturnType<CheerioAPI>, url: string) => {
    if (nodes.size > 25000) throw Error("DOM 节点超限");
    nodes.set(++seq, { el, url });
    return seq;
  };
  const samples: string[] = [];
  const requested = new Set<string>(),
    links = new Set<string>();
  const origin = webUrl(input.url).origin;
  let declared: number | undefined;
  const nextLinks = new Set<string>();
  let directoryPages = 0;
  function evaluate(source: string) {
    const begin = Date.now();
    until = begin + Math.min(remaining, 1500);
    if (remaining <= 0) throw Error("脚本计算超时");
    const result = vm.evalCode(source, "crawler.js", { type: "global" });
    try {
      if (result.error) {
        const message =
          vm.typeof(result.error) === "string"
            ? vm.getString(result.error)
            : "语法错误、内存超限或计算超时";
        throw Error(message.slice(0, 240));
      }
      if (vm.typeof(result.value) !== "string")
        throw Error("脚本未返回有效数据");
      const str = vm.getString(result.value);
      if (str.length > 8_000_000) throw Error("输出超限");
      return JSON.parse(str);
    } finally {
      result.dispose();
      remaining -= Date.now() - begin;
    }
  }
  try {
    const dom = vm.newFunction("dom", (index, op, css, field) => {
      if (
        ++ops > 100000 ||
        Date.now() > until ||
        !index ||
        vm.typeof(index) !== "number" ||
        ![op, css, field].every((v) => v && vm.typeof(v) === "string")
      )
        throw Error("DOM 操作无效或超限");
      const node = nodes.get(vm.getNumber(index)),
        method = vm.getString(op),
        selector = vm.getString(css),
        key = vm.getString(field);
      if (!node || !validSelector(selector) || selector.split(">").length > 12)
        throw Error("无效节点或不支持的 CSS " + selector.slice(0, 80));
      const { el, url } = node;
      const target = selector ? el.find(selector) : el;
      if (method === "all")
        return vm.newString(
          JSON.stringify(
            target
              .toArray()
              .slice(0, maxJobs() + 1)
              .map((_, i) => register(target.eq(i), url)),
          ),
        );
      const one = target.first();
      if (method === "text")
        return vm.newString(
          one.text().replace(/\s+/g, " ").trim().slice(0, 60000),
        );
      if (method === "body")
        return vm.newString(plainText(one.html() || "").slice(0, 60000));
      if (!/^(href|title|datetime|id|class|data-[\w-]+)$/.test(key))
        throw Error("不支持的属性");
      const v = one.attr(key) || "";
      return vm.newString(
        method === "link" && v && !/^(javascript:|#|mailto:|tel:)/i.test(v)
          ? webUrl(v, url).href
          : method === "attr"
            ? v.slice(0, 2048)
            : "",
      );
    });
    vm.setProp(vm.global, "dom", dom);
    dom.dispose();
    evaluate(
      sdk +
        "\n" +
        code +
        "\nconst iterator=crawl(" +
        JSON.stringify(input.url) +
        ");'true'",
    );
    let payload: unknown = null;
    let requestError = "",
      coverageError = "",
      failures = 0;
    while (true) {
      const result = evaluate(
        "try{JSON.stringify(iterator." +
          (requestError ? "throw" : "next") +
          "(JSON.parse(" +
          JSON.stringify(JSON.stringify(payload)) +
          ')))}catch(e){throw String(e)+" "+String(e.stack||"").slice(0,120)}',
      );
      requestError = "";
      if (result?.done === true) {
        const parsed = output.safeParse(result.value);
        if (!parsed.success) {
          const i = parsed.error.issues[0];
          throw Error("输出字段错误 " + i.path.join(".") + " " + i.message);
        }
        const { jobs, total, complete } = parsed.data;
        if (!jobs.length || jobs.length > maxJobs())
          throw Error("没有提取到岗位或超出上限");
        const unique = new Set<string>();
        const out: RawJob[] = [];
        let invalid = 0;
        for (const j of jobs) {
          const u = webUrl(j.url, input.url);
          const job = {
            ...j,
            url: u.href,
            id: String(j.id || u.href + "#" + j.title),
          };
          const name = normalize(j.title);
          const fragment = normalize(j.text).slice(0, 12);
          if (
            u.origin !== origin ||
            (!links.has(u.href) &&
              !requested.has(u.href) &&
              !samples.some((s) => s.includes(normalize(u.href)))) ||
            !samples.some((s) => s.includes(name)) ||
            !samples.some((s) => s.includes(fragment)) ||
            /^(招聘信息|立即申请|岗位职责|更多职位|下一页|查看详情|登录|职位名称|职位列表)$/.test(
              j.title,
            ) ||
            unique.has(job.id)
          ) {
            invalid++;
            continue;
          }
          unique.add(job.id);
          for (const entry of splitNotice(job)) {
            if (blockedPosting(entry)) {
              invalid++;
              continue;
            }
            out.push(entry);
          }
        }
        if (!out.length)
          throw Error(
            "全部岗位缺乏原文标题、正文或同站链接证据，或属于栏目/登录提示",
          );
        let warning = complete
          ? ""
          : parsed.data.warning || "代码未确认完整覆盖";
        if (
          out.some((j) =>
            summaryOnly({
              岗位名称: j.title,
              岗位职责: j.text,
              任职要求: j.fields?.任职要求 || "",
            }),
          )
        )
          warning = "部分岗位仅有列表摘要，请继续获取详情";
        if (invalid)
          warning = "有 " + invalid + " 条重复或未通过原文与链接核验";
        if ([...nextLinks].some((u) => !requested.has(u)))
          warning = "有未访问的下一页";
        for (const n of [total, declared])
          if (n != null && n !== jobs.length)
            warning = "目录数量不一致 " + jobs.length + "/" + n;
        if (out.length > maxJobs()) warning = "达到岗位上限";
        if (coverageError) warning = coverageError;
        return {
          jobs: out.slice(0, maxJobs()),
          complete: !warning,
          warning: warning || undefined,
          rule: { kind: "spider", code, requests: requested.size },
        };
      }
      const req = command.parse(result?.value);
      const u = webUrl(req.url, input.url);
      if (
        u.origin !== origin ||
        requested.has(u.href) ||
        requested.size >= maxJobs() + maxPages()
      )
        throw Error("请求跨站、重复或超过预算");
      if (!requested.size && u.href !== webUrl(input.url).href)
        throw Error("第一步须访问入口 start");
      const directory =
        !requested.size ||
        nextLinks.has(u.href) ||
        [...u.searchParams.keys()].some((k) =>
          /^(page|pageIndex|pageNum|pageNo|offset|cursor)$/i.test(k),
        );
      requested.add(u.href);
      if (requested.size % 50 === 0)
        input.log("爬虫运行 · 已读取 " + requested.size + " 个地址");
      let snap: Snapshot;
      try {
        if (directory && ++directoryPages > maxPages())
          throw Error("超过目录页数上限");
        snap = await read(u.href, req.kind);
      } catch (e) {
        // Allow the script to return records already collected, but a caught
        // fetch failure can never result in a complete release.
        coverageError = "读取中断 · " + (e as Error).message.slice(0, 120);
        if (++failures > 3) throw Error(coverageError);
        payload = requestError = coverageError;
        continue;
      }
      if (webUrl(snap.url).origin !== origin)
        throw Error("入口重定向至其他站点");
      requested.add(snap.url);
      const raw = snap.html ?? JSON.stringify(snap.json);
      bytes += raw.length;
      if (bytes > 40_000_000) throw Error("累计读取超限");
      if (req.kind === "json") {
        samples.push(normalize(raw));
        payload = snap.json;
        continue;
      }
      const $ = load(raw);
      $(
        "script,style,iframe,svg,template,noscript,form input,textarea,.s-sim-grid,.related-jobs,.similar-jobs,[class*=recommend]",
      ).remove();
      const text = $("body").text();
      if (/请先完成安全验证|请完成人机验证/.test(text)) throw Error("需要验证");
      samples.push(normalize(text));
      if (samples.length === 1) {
        const match = text.match(
          /共\s*(\d+)\s*(?:条记录|个(?:在招)?(?:校招|社招)?(?:职位|岗位))|岗位总数[：:]\s*(\d+)/,
        );
        if (match) declared = Number(match[1] || match[2]);
      }
      $("a[href]").each((_, el) => {
        try {
          const href = $(el).attr("href")!;
          if (!href || /^(javascript:|#)/i.test(href)) return;
          const link = webUrl(href, snap.url);
          if (link.origin !== origin) return;
          links.add(link.href);
          const number = Number($(el).text().trim());
          const numbered =
            Number.isInteger(number) &&
            number > 1 &&
            link.pathname === new URL(snap.url).pathname &&
            [...link.searchParams.entries()].some(
              ([k, v]) =>
                /^(page|pageIndex|pageNum|pageNo)$/i.test(k) &&
                Number(v) === number,
            );
          if (
            (numbered || /^(下一页|下页|next)$/i.test($(el).text().trim())) &&
            !$(el).is(".disabled,[disabled]")
          )
            nextLinks.add(link.href);
        } catch {}
      });

      const root = register($.root(), snap.url);
      if (nodes.size > 16000) throw Error("页面节点过多");
      payload = { id: root, url: snap.url };
    }
  } finally {
    nodes.clear();
    vm.dispose();
  }
}
