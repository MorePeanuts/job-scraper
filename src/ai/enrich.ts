import { fitsContext, fitPrompt } from "./context.js";
import { z } from "zod";
import type { Fields, RawJob } from "../contracts.js";
import { enums } from "../catalog.js";
import { extract, parent } from "../crawl/normalize.js";
import { aiStatus, ask } from "./client.js";
import { normalizeLocation } from "../crawl/location.js";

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
