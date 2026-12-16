import { load } from "cheerio";
import { z } from "zod";
import type { CrawlInput, CrawlResult, RawJob } from "../contracts.js";
import { runtime } from "../runtime.js";
import { read, webUrl, copperPage } from "./http.js";

export const maxJobs = () => runtime().crawl.maxJobs;
export const maxPages = () => runtime().crawl.maxPages;

const nonempty = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const tencentJob = z.object({
  PostId: nonempty.regex(/^\d+$/),
  RecruitPostName: nonempty,
  LocationName: z.string().nullish(),
  Responsibility: z.string().nullish(),
  Requirement: z.string().nullish(),
});
const ncssJob = z.object({
  jobId: nonempty.regex(/^\w+$/),
  jobName: nonempty,
  jobType: z.string(),
  corpId: nonempty,
  areaCodeName: z.string().nullish(),
  degreeName: z.string().nullish(),
  publishDate: z.number().nullish(),
  major: z.string().nullish(),
});
async function json<T>(url: string, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await (await read(url)).json());
  if (!parsed.success)
    throw new Error(
      "来源响应结构异常：" + parsed.error.issues[0].path.join("."),
    );
  return parsed.data;
}

type ListPage<T> = { total: number; rows: T[] };
export async function paged<T>(
  input: CrawlInput,
  kind: string,
  list: (page: number) => Promise<ListPage<T>>,
  detail: (row: T) => Promise<RawJob>,
  identity?: (row: T) => string,
): Promise<CrawlResult> {
  const jobs = new Map<string, RawJob>();
  let expected: number | undefined;
  let repeated = 0;
  let warning: string | undefined;
  try {
    for (let page = 1; page <= maxPages(); page++) {
      let { total, rows } = await list(page);
      if (identity && rows.some((row) => jobs.has(identity(row)))) {
        input.log(kind + " 分页重叠，重读第 " + page + " 页并按来源编号去重");
        const retry = await list(page);
        if (retry.total !== total) warning = "重读时目录总数发生变化";
        rows = retry.rows;
      }
      expected ??= total;
      if (expected !== total) warning = "采集期间岗位总数有变动";
      input.log(`${kind} 第 ${page} 页，目录共 ${total} 个岗位`);
      if (!rows.length) break;
      const size = jobs.size;
      for (const row of rows) {
        if (identity && jobs.has(identity(row))) continue;
        const job = await detail(row);
        if (jobs.has(job.id!)) throw new Error("分页重复或列表变动");
        jobs.set(job.id!, job);
        if (jobs.size >= maxJobs()) break;
      }
      if (jobs.size >= Math.min(expected, maxJobs())) break;
      if (size === jobs.size) {
        if (++repeated >= 2) throw Error("连续两页重复，暂停分页");
        input.log("整页重复，继续检查下一页");
      } else repeated = 0;
    }
  } catch (err) {
    if (!jobs.size) throw err;
    warning = "分页或详情采集中断：" + (err as Error).message;
  }
  if (jobs.size !== expected)
    warning =
      (warning ?? "页数或岗位采集不完整") + `（${jobs.size}/${expected}）`;
  return {
    jobs: [...jobs.values()],
    complete: !warning,
    rule: { kind },
    warning,
  };
}

const base = "https://careers.tencent.com/tencentcareer/api/post/";
function tencent(input: CrawlInput) {
  return paged(
    input,
    "腾讯招聘",
    async (page) => {
      const { Data } = await json(
        base + `Query?area=cn&language=zh-cn&pageIndex=${page}&pageSize=50`,
        z.object({
          Code: z.literal(200),
          Data: z.object({ Posts: z.array(tencentJob), Count: count }),
        }),
      );
      return { total: Data.Count, rows: Data.Posts };
    },
    async (row) => {
      const { Data: d } = await json(
        base + "ByPostId?language=zh-cn&postId=" + row.PostId,
        z.object({ Code: z.literal(200), Data: tencentJob }),
      );
      if (d.PostId !== row.PostId || !d.Responsibility)
        throw new Error("腾讯职位详情与目录不匹配或正文缺失");
      // LastUpdateTime denotes modification time, not publication.
      return {
        id: d.PostId,
        title: d.RecruitPostName,
        url: "https://careers.tencent.com/jobdesc.html?postId=" + d.PostId,
        text: [d.Responsibility, d.Requirement].join("\n"),
        fields: {
          工作类型: /实习/.test(d.RecruitPostName) ? "实习" : "社招",
          地点: d.LocationName ?? "",
          岗位职责: d.Responsibility,
          任职要求: d.Requirement ?? "",
        },
      };
    },
    (row) => row.PostId,
  );
}

function ncss(input: CrawlInput, corp: string) {
  const prefix = "https://www.ncss.cn/student/jobs/";
  return paged(
    input,
    "国家大学生就业服务平台",
    async (page) => {
      const { data } = await json(
        prefix + `corp/jobs.json?corpId=${corp}&offset=${page}&limit=20`,
        z.object({
          flag: z.literal(true),
          data: z.object({
            list: z.array(ncssJob),
            pagenation: z.object({ count }),
          }),
        }),
      );
      if (data.list.some((r) => r.corpId !== corp))
        throw new Error("企业编号不匹配");
      return { total: data.pagenation.count, rows: data.list };
    },
    async (row) => {
      const url = prefix + row.jobId + "/detail.html";
      const $ = load(await (await read(url)).text());
      const body = $(".jobdetail-box .mainContent").first().text().trim();
      if (!body || !$("#jobName").text().trim())
        throw new Error("国家大学生就业服务平台详情缺失");
      const degree = row.degreeName?.match(/专科|大专|本科|硕士|博士/)?.[0];
      return {
        id: row.jobId,
        title: row.jobName,
        url,
        text: body + "\n专业：" + (row.major ?? ""),
        fields: {
          学历: degree === "专科" ? "大专" : (degree ?? ""),
          地点: row.areaCodeName ?? "",
          工作类型:
            row.jobType === "03"
              ? "实习"
              : row.jobType === "02"
                ? "兼职"
                : row.jobType === "01"
                  ? "校招"
                  : "",
          发布时间: row.publishDate
            ? new Date(row.publishDate + 8 * 3600_000)
                .toISOString()
                .slice(0, 10)
            : "",
        },
      };
    },
    (row) => row.jobId,
  );
}

export function plainText(html: string) {
  const $ = load(html);
  $("br, p, div, li, tr, h1, h2, h3, h4, section").before("\n");
  $("script,style,noscript").remove();
  return $("body")
    .text()
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

async function greenhouse(board: string): Promise<CrawlResult> {
  const { jobs, meta } = await json(
    `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`,
    z.object({
      jobs: z.array(
        z.object({
          id: count,
          title: nonempty,
          absolute_url: nonempty,
          content: z.string(),
          location: z.object({ name: z.string() }).nullish(),
        }),
      ),
      meta: z.object({ total: count }),
    }),
  );
  const seen = new Set(jobs.map((j) => j.id));
  const complete =
    seen.size === meta.total &&
    jobs.length === meta.total &&
    jobs.length <= maxJobs();
  return {
    rule: { kind: "Greenhouse", board },
    complete,
    warning: complete ? undefined : "岗位超过上限或数量与目录不符",
    jobs: jobs.slice(0, maxJobs()).map((j) => ({
      title: j.title,
      id: String(j.id),
      url: webUrl(j.absolute_url).href,
      text: plainText(
        j.content.includes("&lt;") ? plainText(j.content) : j.content,
      ),
      fields: { 地点: j.location?.name ?? "" },
    })),
  };
}

async function lever(board: string, region: string): Promise<CrawlResult> {
  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < maxPages(); page++) {
    const rows = await json(
      `https://api${region}.lever.co/v0/postings/${board}?mode=json&skip=${page * 100}&limit=100`,
      z.array(
        z.object({
          id: nonempty,
          text: nonempty,
          hostedUrl: nonempty,
          descriptionPlain: z.string(),
          categories: z.object({
            location: z.string().nullish(),
            commitment: z.string().nullish(),
          }),
          lists: z.array(z.object({ text: z.string(), content: z.string() })),
          additionalPlain: z.string().nullish(),
        }),
      ),
    );
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error("Lever 分页重复");
      if (jobs.length === maxJobs()) break;
      seen.add(row.id);
      jobs.push({
        id: row.id,
        title: row.text,
        url: webUrl(row.hostedUrl).href,
        fields: { 地点: row.categories.location ?? "" },
        text: [
          row.categories.commitment,
          row.descriptionPlain,
          ...row.lists.map((l) => l.text + "\n" + plainText(l.content)),
          row.additionalPlain,
        ].join("\n"),
      });
    }
    if (jobs.length === page * 100 + rows.length && rows.length < 100)
      return { rule: { kind: "Lever", board }, jobs, complete: true };
    if (jobs.length === maxJobs()) break;
  }
  return {
    jobs,
    rule: { kind: "Lever", board },
    complete: false,
    warning: "达到分页或岗位上限",
  };
}

// Only parse the publicly rendered list. Never execute embedded JavaScript or
// assume the visible page is the complete inventory of this recruitment track.
async function baidu(input: CrawlInput): Promise<CrawlResult> {
  const html = await (await read(input.url)).text();
  const $ = load(html);
  const text = $("script")
    .toArray()
    .map((el) => $(el).html())
    .find((s) => s?.includes("window.__INITIAL_DATA__"));
  const data = text?.match(/"listData":(\{[\s\S]*?\}),"indexData":/)?.[1];
  if (!data) throw new Error("百度招聘公开列表未找到");
  const list = z
    .object({
      recruitType: z.enum(["SOCIAL", "GRADUATE", "INTERN"]),
      total: count,
      listDetailData: z.array(
        z.object({
          name: nonempty,
          postId: nonempty.regex(/^[\w-]+$/),
          workContent: nonempty,
          serviceCondition: z.string().nullish(),
          education: z.string().nullish(),
          workPlace: z.string().nullish(),
          publishDate: z.string().nullish(),
        }),
      ),
    })
    .safeParse(JSON.parse(data));
  if (!list.success) throw new Error("百度招聘公开岗位结构变化");
  const { recruitType, total, listDetailData } = list.data;
  const jobs = listDetailData.slice(0, maxJobs()).map((j) => ({
    id: j.postId,
    title: j.name,
    url: "https://talent.baidu.com/jobs/detail/" + recruitType + "/" + j.postId,
    text: [j.workContent, j.serviceCondition].join("\n"),
    fields: {
      岗位职责: j.workContent,
      任职要求: j.serviceCondition ?? "",
      学历: j.education ?? "",
      地点: j.workPlace ?? "",
      工作类型: { SOCIAL: "社招", GRADUATE: "校招", INTERN: "实习" }[
        recruitType
      ],
      发布时间: j.publishDate ?? "",
    },
  }));
  const complete =
    total === jobs.length && new Set(jobs.map((j) => j.id)).size === total;
  return {
    jobs,
    complete,
    rule: { kind: "百度招聘", recruitType },
    warning: complete
      ? undefined
      : "仅获取百度招聘公开展示页（" +
        jobs.length +
        "/" +
        total +
        "），未确认其余分页",
  };
}

async function copper(input: CrawlInput, campus: boolean) {
  const code = campus ? "M000510" : "M000476";
  const $ = load(await (await read(input.url)).text());
  if ($(".con").attr("data-code") !== code) throw Error("目录菜单已变化");
  const row = z.object({
    menuCode: z.literal(code),
    id: z.union([z.string(), z.number()]),
    title: nonempty,
    single10: z.string(),
    single8: z.string().nullish(),
    single5: z.string().nullish(),
    content1: z.string().nullish(),
    content2: z.string().nullish(),
    postTime: z.string().nullish(),
    endDate: z.string().nullish(),
  });
  return paged(
    input,
    "公开招聘目录",
    async (page) => {
      const r = z
        .object({
          content: z.array(row),
          number: z.literal(page - 1),
          numberOfElements: count,
          totalPages: count,
          totalElements: count,
        })
        .parse(await copperPage(code, page));
      if (
        r.totalPages !== Math.ceil(r.totalElements / 10) ||
        r.content.length !== r.numberOfElements
      )
        throw Error("目录分页变化");
      return { total: r.totalElements, rows: r.content };
    },
    async (j) => {
      // The application URL is a public data field, never a network target here.
      const link = new URL(j.single10);
      if (link.protocol !== "https:" || link.username || link.password)
        throw Error("职位链接异常");
      if (!["www.jxcc.com", "jthr.jxcc.com"].includes(link.hostname))
        throw Error("职位链接归属异常");
      const duty = plainText(j.content1 || ""),
        req = plainText(j.content2 || "");
      if (!duty && !req) throw Error("职位正文缺失");
      return {
        id: String(j.id),
        url: link.href,
        title: j.title,
        text: duty + "\n" + req,
        fields: {
          岗位职责: duty,
          任职要求: req,
          工作类型: j.title.includes("实习")
            ? "实习"
            : campus
              ? "校招"
              : "社招",
          学历: j.single5 || "",
          地点: j.single8 || "",
          发布时间: j.postTime || "",
          截止时间: j.endDate || "",
        },
      };
    },
    (j) => String(j.id),
  );
}

export function platform(input: CrawlInput): Promise<CrawlResult> | undefined {
  const { hostname, pathname } = webUrl(input.url);
  if (
    hostname === "www.jxcc.com" &&
    /^\/join\/(xy|sh)JoinList\.html$/.test(pathname)
  )
    return copper(input, pathname.includes("/xy"));
  if (
    hostname === "talent.baidu.com" &&
    /^\/jobs\/(social-)?list\/?$/.test(pathname)
  )
    return baidu(input);
  if (hostname === "careers.tencent.com" && !/jobdesc/i.test(pathname))
    return tencent(input);
  const corp = pathname.match(/^\/student\/jobs\/(\w+)\/corp.html$/)?.[1];
  if (/^(www\.)?ncss\.cn$/.test(hostname) && corp) return ncss(input, corp);
  const board = pathname.match(/^\/([\w-]+)\/?$/)?.[1];
  if (!board) return;
  if (/^(job-)?boards\.greenhouse\.io$/.test(hostname))
    return greenhouse(board);
  if (/^jobs(\.eu)?\.lever\.co$/.test(hostname))
    return lever(board, hostname.includes(".eu.") ? ".eu" : "");
}
