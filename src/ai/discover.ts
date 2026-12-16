import { read, webUrl } from "../crawl/http.js";
import { load } from "cheerio";
import { z } from "zod";
import { requestJson } from "./client.js";
import { runtime } from "../runtime.js";
type Log = (msg: string) => void;
export const identity = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s/g, "");
export async function campusDirectory(name: string, log: Log) {
  // Search the public listing by legal name. Syndicated posts often have no
  // company ID or name another employer, so verify the tenant page separately.
  const prefix = "https://www.ncss.cn/student/jobs/";
  try {
    const res = await read(
      prefix +
        "jobslist/ajax/?jobName=" +
        encodeURIComponent(name) +
        "&offset=1&limit=20",
    );
    const schema = z.object({
      flag: z.literal(true),
      data: z.object({
        list: z.array(
          z.object({
            recName: z.string().nullish(),
            recId: z.string().nullish(),
          }),
        ),
      }),
    });
    const { data } = schema.parse(await res.json());
    const ids = new Set(
      data.list
        .filter(
          (r) =>
            identity(r.recName || "") === identity(name) &&
            /^\w{8,50}$/.test(r.recId || ""),
        )
        .map((r) => r.recId),
    );
    if (ids.size !== 1) return;
    const url = prefix + [...ids][0] + "/corp.html";
    const $ = load(await (await read(url)).text());
    $("script,style").remove();
    if (!identity($("title,body").text()).includes(identity(name))) return;
    log("平台检索 · 国家大学生就业服务平台全称与企业编号匹配");
    return url;
  } catch {
    log("就业平台检索不可用，继续查找其他入口");
  }
}
export async function proposals(
  name: string,
  includeJobs: boolean,
  log: Log,
  retry = false,
) {
  const search =
    runtime().provider === "responses" && runtime().responses.search;
  const prompt =
    "检索企业 " +
    JSON.stringify(name) +
    " 的真实公开页面。" +
    (includeJobs
      ? (retry
          ? "上次未找到可用目录。请换关键词，按企业简称、当年校园招聘、招聘简章、前程无忧专题、国聘、北森、Moka、飞书招聘、高校就业网分别搜索。"
          : "分别搜索招聘官网、校招和社招岗位目录、第三方专属招聘站与最近的招聘简章。") +
        "优先直接列出职位的深层链接，优先当前招聘季。保留不同渠道备选，排除平台首页、其他企业、搜索结果和泛资讯。"
      : "只查公司介绍页。") +
    '不要猜网址，未知留空。仅输出 JSON {"about":"企业介绍URL","jobs":["招聘列表或简章URL"]}，最多5个招聘网址。';
  try {
    const raw = await requestJson(prompt, search);
    const { about, jobs } = z
      .object({
        about: z.string().nullish(),
        jobs: z.union([z.string(), z.array(z.string())]).nullish(),
      })
      .parse(raw);
    const links = [
      about,
      ...(includeJobs && jobs ? [jobs].flat().slice(0, 5) : []),
    ].flatMap((v) => {
      try {
        if (v && v.length < 2048) return [webUrl(v).href];
      } catch {}
      return [];
    });
    log(
      "AI " +
        (retry ? "补充检索" : "检索") +
        " · 提出 " +
        new Set(links).size +
        " 个候选页面",
    );
    return links;
  } catch (e) {
    log(
      "候选检索失败 · " +
        (e instanceof Error && e.message.startsWith("AI ")
          ? e.message
          : "未取得有效网址"),
    );
    return [];
  }
}
