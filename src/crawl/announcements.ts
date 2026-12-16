import type { RawJob } from "../contracts.js";
export function splitNotice(job: RawJob): RawJob[] {
  if (!/(招聘简章|招聘公告|招聘启事|招聘信息|招聘计划)/.test(job.title))
    return [job];
  const source = job.text;
  const section =
    source.match(
      /(?:^|\n)[一二三四五六七八九十]+、(?:招聘岗位(?:简介)?|岗位信息|岗位简介)\s*\n([\s\S]+?)(?=\n[一二三四五六七八九十]+、|$)/,
    )?.[1] || source;
  const named = section
    .match(/(?:岗位名称|招聘岗位|职位名称)[：:]\s*([^\n]{2,65})/)?.[1]
    ?.trim();
  const markers = [
    ...section.matchAll(
      /(?:^|\n)[（(][一二三四五六七八九十]+[）)]\s*([^\n：:]{2,48})\n(?=(?:1[、.]\s*)?(?:岗位职责|工作职责|招聘数量|岗位要求))/g,
    ),
  ];
  const titles = markers.length
    ? markers.map((m) => m[1].trim())
    : [named || job.title.match(/年(.{2,24}?)岗位招聘简章$/)?.[1]];
  const published =
    source.match(
      /(?:^|\n)(\d{4}-\d{2}-\d{2})(?=\s*(?:立即投递|申请|\n))/,
    )?.[1] || "";
  return titles.map((t, i) => {
    const segment = markers.length
      ? section.slice(markers[i].index, markers[i + 1]?.index)
      : section;
    const duties = segment.match(
      /(?:岗位职责|工作职责|工作内容)[：:]?\s*([\s\S]*?)(?=\n(?:\d+[.、]|[（(][一二三四五六七八九十]+[）)])(?:招聘数量|工作地点|任职|招聘条件|岗位要求)|$)/,
    )?.[1];
    const req =
      segment.match(
        /(?:任职资质要求|任职资格|岗位要求)[：:]?\s*([\s\S]*)/,
      )?.[1] || source.match(/(?:学历条件|学历要求)[：:]?\s*([^\n]+)/)?.[1];
    return {
      ...job,
      title: t || job.title,
      id: markers.length ? job.url + "#" + t : job.id,
      fields: {
        ...job.fields,
        ...(published ? { 发布时间: published } : {}),
        ...(duties?.trim() ? { 岗位职责: duties.trim() } : {}),
        ...(req?.trim() ? { 任职要求: req.trim() } : {}),
        ...(segment.match(/工作地点[：:]\s*([^\n。]+)/)?.[1]
          ? { 地点: segment.match(/工作地点[：:]\s*([^\n。]+)/)![1] }
          : {}),
      },
    };
  });
}

// Mirror sections can publish the exact same long notice at different URLs.
// Keep sub-positions distinct, even if they share the whole notice body.
export function postingKeys(job: RawJob): string[] {
  const keys = [JSON.stringify([job.url, job.title, job.fields?.地点 || ""])];
  const start = job.text.indexOf("一、");
  if (start >= 0 && /招聘简章|招聘公告/.test(job.text.slice(0, start))) {
    const body = job.text.slice(start).replace(/\s+/g, "");
    if (body.length >= 300)
      keys.push(JSON.stringify([new URL(job.url).hostname, job.title, body]));
  }
  return keys;
}

export function blockedPosting(job: RawJob) {
  if (
    /登录查看(?:岗位描述|职位详情)|登录后(?:免费)?查看[：:]?\s*完整岗位描述/.test(
      job.text,
    )
  )
    return "详情需要登录";
  if (
    /(?:公告|简章(?:[（(][^（）()]+[）)])?|招聘启事|招聘计划|20\d{2}年?(?:度|届)?(?:校园招聘|社会招聘|校招|社招))$|^(?:管培生岗位|子公司岗位|招聘岗位|岗位类别)$/.test(
      job.title.trim(),
    )
  )
    return "公告或栏目标题";
  return "";
}

// A directory and a notice index may link to different URLs for the same
// posting. Compare excerpts only within one employer, host, title and city.
export function mirrorKey(job: RawJob, location: string) {
  return JSON.stringify([
    new URL(job.url).hostname,
    job.title.trim().replace(/岗位$/, ""),
    location.trim(),
  ]);
}
export function sameExcerpt(a: RawJob, b: RawJob) {
  const left = a.text.replace(/\s+/g, ""),
    right = b.text.replace(/\s+/g, "");
  return (
    Math.min(left.length, right.length) >= 100 &&
    (left.includes(right) || right.includes(left)) &&
    (!a.fields?.发布时间 ||
      !b.fields?.发布时间 ||
      a.fields.发布时间 === b.fields.发布时间) &&
    (!a.fields?.截止时间 ||
      !b.fields?.截止时间 ||
      a.fields.截止时间 === b.fields.截止时间)
  );
}
