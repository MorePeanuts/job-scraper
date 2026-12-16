import { fitsContext, fitPrompt } from "./context.js";
import { z } from "zod";
import type { Fields, RawJob } from "../contracts.js";
import { categories, enums } from "../catalog.js";
import { fieldsOf, shanghai } from "../fields.js";
import { aiStatus, ask } from "./client.js";
import { normalizeLocation } from "./location.js";

const parent = new Map(
  Object.entries(categories).flatMap(([top, children]) =>
    children.map((child) => [child, top] as const),
  ),
);

// Only unambiguous title patterns belong here. Ambiguous positions are classified
// in batches using the title and a short excerpt, never rewriting the full text.
const titles: [RegExp, string][] = [
  [/管培生|储备干部/, "管培生/储备干部"],
  [/产品经理|产品策划|product manager/i, "产品经理"],
  [/项目经理|项目管理|project manager/i, "项目管理"],
  [/游戏.*策划|游戏制作人/, "游戏策划/制作"],
  [/售前.*工程师|售后.*工程师/, "售前售后工程师"],
  [/测试开发|软件测试|测试工程师|测试研发/, "测试工程师"],
  [/前端开发|前端工程师|前端研发|front[- ]?end developer/i, "前端开发"],
  [/(?:iOS|Android|移动端|安卓).{0,5}(?:工程师|开发|研发)/i, "移动研发"],
  [/算法工程师|算法研究|算法开发|机器学习|深度学习|大模型研发/, "人工智能"],
  [/数据工程师|数据仓库|大数据开发|数据开发/, "数据工程师"],
  [
    /服务器开发|后台开发|后端开发|后端研发|软件工程师|软件研发|软件开发|全栈开发|software engineer/i,
    "软件研发",
  ],
  [/运维工程师|系统运维|SRE工程师/i, "运维支持"],
  [/人力资源|招聘专员|HRBP/i, "人事"],
  [/律师|法务专员|合规专员/, "合规风控/法务/律师"],
  [/会计|出纳|财务专员/, "财务"],
  [/新媒体运营/, "新媒体运营"],
  [/电商运营/, "电商运营"],
  [/交互设计|UI设计|视觉设计/i, "视觉/交互设计"],
  [/动画设计|动效设计/, "动画动效设计"],
  [/商务拓展/, "商务拓展"],
];

function degree(raw: string) {
  for (const clause of raw.split(/[。！？；;\n]/)) {
    if (/优先|不限|加分项/.test(clause) && !/以上|最低/.test(clause)) continue;
    const value = clause.match(/大专|专科|本科|硕士|博士/)?.[0];
    if (value && !/专科医院|专科医生/.test(clause))
      return value === "专科" ? "大专" : value;
  }
}

function date(raw: string): string {
  if (
    /T\d\d:\d\d.*(Z|[-+]\d\d:?\d\d)$/.test(raw) &&
    Number.isFinite(Date.parse(raw))
  )
    return shanghai(new Date(raw)).date;
  const m = raw.match(
    /^(\d{4})[年.\/-](\d{1,2})[月.\/-](\d{1,2})(?:日|\s|T|$)/,
  );
  return m
    ? m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0")
    : "";
}

// Dates in employer introductions ("截至…公司有…") are not application deadlines.
export function deadline(job: RawJob): string {
  return (
    date(job.fields?.截止时间 || "") ||
    date(
      job.text.match(
        /(?:截止日期|截止时间|报名截止|(?:报名|申请|投递)截至|结束时间)\s*[：:]?\s*(?:截至|至|为)?\s*(\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?)/,
      )?.[1] || "",
    )
  );
}

export function extract(company: string, job: RawJob) {
  const f: Fields = {
    ...job.fields,
    公司: company,
    岗位名称: job.title,
    申请链接: job.fields?.申请链接 || job.url,
  };
  if (!f.岗位职责 && !f.任职要求) {
    const split = job.text.search(
      /(?:^|\n)\s*[【[]?(?:任职要求|任职资格|岗位要求|职位要求|Qualifications)\s*[：:\]】\n]/i,
    );
    f.岗位职责 = (split < 0 ? job.text : job.text.slice(0, split)).trim();
    if (split >= 0) f.任职要求 = job.text.slice(split).trim();
  }
  const type =
    job.title +
    (job.url.match(/\/social\/jobs\//) && job.text.includes("社会招聘")
      ? " 社招"
      : "") +
    "\n" +
    (job.text.match(
      /(?:招聘类型|工作类型|工作性质|岗位类型)\s*[：:]\s*([^\n]{1,12})/,
    )?.[1] || "");
  if (!enums.工作类型.includes(f.工作类型)) {
    f.工作类型 = /实习|\bintern(ship)?\b/i.test(type)
      ? "实习"
      : /兼职/.test(type)
        ? "兼职"
        : /校园招聘|校招|应届生/.test(type)
          ? "校招"
          : /社会招聘|社招/.test(type)
            ? "社招"
            : "";
  }
  f.地点 = normalizeLocation(
    f.地点 ||
      job.text.match(
        /(?:工作地点|工作城市|工作地区)\s*[：:]\s*([^\n；。]{1,45})/,
      )?.[1] ||
      "",
  );
  f.学历 = degree(f.学历 || f.任职要求 || job.text) || degree(job.text) || "";
  f.发布时间 = date(
    f.发布时间 ||
      job.text.match(
        /(?:发布日期|发布时间|发布于)\s*[：:]?\s*([\d./年月日-]+)/,
      )?.[1] ||
      "",
  );
  f.截止时间 = deadline(job);
  if (!parent.has(f.二级分类))
    f.二级分类 = titles.find(([re]) => re.test(job.title))?.[1] || "";
  if (f.二级分类) f.一级分类 = parent.get(f.二级分类)!;
  return fieldsOf(f, "job");
}

const output = z.object({
  index: z.number().int(),
  category: z.string().nullish(),
  type: z.string().nullish(),
  location: z.string().nullish(),
});

async function classify(indices: number[], jobs: RawJob[], fields: Fields[]) {
  const samples = indices.map((index) => ({
    index,
    title: jobs[index].title,
    excerpt: jobs[index].text.slice(0, 380),
  }));
  const header = `逐项判断职位。只输出 JSON {"items":[{"index":原始整数索引,"category":"二级分类","type":"工作类型","location":"工作地点原文"}]}。
category 只可选 ${JSON.stringify([...parent.keys()])}。type 仅在原文明确写明实习、兼职、校招或社招时选，否则留空。location 必须连续照抄任职地点，不能用公司总部。未知值留空，保留所有索引。
`;
  const prompt = header + JSON.stringify(samples);
  if (indices.length > 1 && !fitsContext(prompt)) {
    const half = Math.ceil(indices.length / 2);
    await classify(indices.slice(0, half), jobs, fields);
    await classify(indices.slice(half), jobs, fields);
    return;
  }
  const data = await ask(
    indices.length === 1
      ? fitPrompt(
          (n) =>
            header +
            JSON.stringify([
              { ...samples[0], excerpt: samples[0].excerpt.slice(0, n) },
            ]),
          0,
          samples[0].excerpt.length,
        )
      : prompt,
  );
  const rows = z.object({ items: z.array(z.unknown()) }).parse(data);
  const used = new Set<number>();
  for (const raw of rows.items) {
    const parsed = output.safeParse(raw);
    if (!parsed.success) continue;
    const { index, category, type, location } = parsed.data;
    if (!indices.includes(index) || used.has(index)) continue;
    used.add(index);
    const f = fields[index];
    const evidence = jobs[index].title + "\n" + jobs[index].text;
    if (!f.二级分类 && category && parent.has(category)) {
      f.一级分类 = parent.get(category)!;
      f.二级分类 = category;
    }
    if (
      !f.工作类型 &&
      type &&
      enums.工作类型.includes(type) &&
      evidence.includes(type)
    )
      f.工作类型 = type;
    if (!f.地点 && location && evidence.includes(location))
      f.地点 = normalizeLocation(location);
  }
}

export async function enrich(
  company: string,
  jobs: RawJob[],
  log: (message: string) => void,
): Promise<Fields[]> {
  const fields = jobs.map((job) => extract(company, job));
  if (!aiStatus().configured) return fields;
  const needs = fields.flatMap((f, index) =>
    !f.二级分类 || !f.地点 || !f.工作类型 ? [index] : [],
  );
  if (!needs.length) return fields;
  const batchSize = 24;
  const total = Math.ceil(needs.length / batchSize);
  log(`AI 补全 ${needs.length} 条岗位 · ${total} 组，按上下文分批`);
  let next = 0;
  let failures = 0;
  const worker = async () => {
    while (next < needs.length && failures < 3) {
      const start = next;
      next += batchSize;
      try {
        await classify(needs.slice(start, next), jobs, fields);
      } catch (e) {
        failures++;
        log(
          "岗位分类未完成，保留原始数据 · " +
            ((e as Error).name === "ZodError"
              ? "返回格式不符合要求"
              : (e as Error).message),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, total) }, worker));
  if (next < needs.length) log("AI 错误达到上限，剩余岗位需复核");
  return fields;
}
