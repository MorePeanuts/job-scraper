import { categories, companyHeaders, jobHeaders, enums } from "./catalog.js";
import type { Fields } from "./contracts.js";

export class Invalid extends Error {
  statusCode = 400;
}

export function webUrl(url: string) {
  try {
    const u = new URL(url);
    return (
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      !!u.hostname &&
      /^https?:\/\//i.test(url)
    );
  } catch {
    return false;
  }
}

export function fieldsOf(
  input: Fields,
  kind: "job" | "company",
  strict = false,
) {
  const out: Fields = {};
  const headers = kind === "company" ? companyHeaders : jobHeaders;
  for (const key of headers) {
    if (key === "图片" || typeof input[key] !== "string") continue;
    let v = input[key].replaceAll("\0", "").trim();
    if (key === "标签")
      v = [
        ...new Set(
          v
            .split(/[,，、]/)
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ].join("，");
    if (v && invalidValue(key, v)) {
      if (strict) throw new Invalid(key + " 格式或取值无效");
      v = "";
    }
    out[key] = v;
  }
  if (
    kind === "job" &&
    out.二级分类 &&
    !categories[out.一级分类]?.includes(out.二级分类)
  ) {
    if (strict) throw new Invalid("一级、二级分类必须属于同一路径");
    out.一级分类 =
      Object.keys(categories).find((k) =>
        categories[k].includes(out.二级分类),
      ) ?? "";
    if (!out.一级分类) out.二级分类 = "";
  }
  return out;
}
function invalidValue(key: string, v: string) {
  if (key === "标签") return v.split("，").some((x) => !enums.标签.includes(x));
  if (enums[key]) return !enums[key].includes(v);
  if (key === "一级分类") return !Object.hasOwn(categories, v);
  if (["申请链接", "校招官网", "社招官网", "信息来源链接"].includes(key))
    return !webUrl(v);
  if (["发布时间", "截止时间"].includes(key))
    return (
      !/^\d{4}-\d\d-\d\d$/.test(v) ||
      !Number.isFinite(Date.parse(v)) ||
      new Date(v).toISOString().slice(0, 10) !== v
    );
  if (key === "校招招聘岗位总数") return v.startsWith("=");
  return false;
}
export function issues(
  f: Fields,
  kind: "job" | "company",
  hasLogo = false,
): string[] {
  const required =
    kind === "job"
      ? [
          "公司",
          "岗位名称",
          "工作类型",
          "学历",
          "一级分类",
          "二级分类",
          "地点",
          "申请链接",
        ]
      : ["名称", "公司全称", "类型", "行业", "规模", "地点", "公司简介"];
  const errors = required.filter((k) => !f[k]);
  if (kind === "job" && summaryOnly(f)) errors.push("仅列表摘要");
  if (kind === "company" && !hasLogo) errors.push("图片");
  if (
    f.地点 &&
    !f.地点
      .split(/[,，、;；\n]/)
      .every(
        (x) =>
          /^(?:北京市|上海市|重庆市|天津市|香港特别行政区|澳门特别行政区)$/.test(
            x.trim(),
          ) || /^[^/]+\/[^/]+(\/[^/]+)?$/.test(x.trim()),
      )
  )
    errors.push("地点格式");
  if (
    kind === "job" &&
    f.工作类型 &&
    ["实习", "校招", "社招", "兼职"].some(
      (t) => t !== f.工作类型 && f.岗位名称?.includes(t),
    )
  )
    errors.push("工作类型与标题不符");
  if (kind === "job" && !f.岗位职责 && !f.任职要求) errors.push("岗位正文");
  if (Object.values(f).some((v) => v.length > 32767))
    errors.push("超出 Excel 单元格长度限制");
  return errors;
}

// A title and a short city/date badge do not establish that a job is open.
export function summaryOnly(fields: Fields) {
  const title = fields.岗位名称?.replace(/\s+/g, "");
  const body = fields.岗位职责?.replace(/\s+/g, "");
  if (!title || !body || fields.任职要求?.trim() || !body.startsWith(title))
    return false;
  const rest = body.slice(title.length).trim().replace(/\s+/g, "");
  if (/^·[^。；：:！!?]{1,240}$/.test(rest)) return true;
  return (
    rest.length <= 52 &&
    /(?:发布|更新|\d{1,2}[-/.]\d{1,2})$/.test(rest) &&
    !/[。；]/.test(rest)
  );
}

export function isOpen(fields: Fields, today = shanghai().date) {
  return (
    !summaryOnly(fields) &&
    !/(?:已失效|已下架|已截止|已结束|停止招聘)/.test(fields.岗位名称 || "") &&
    (!fields.截止时间 || fields.截止时间 >= today)
  );
}

export function shanghai(d = new Date()) {
  const stamp = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return { date: stamp.slice(0, 10), time: stamp.slice(11, 16) };
}
