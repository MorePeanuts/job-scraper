import { db } from "./db.js";
import { scheduleSql, dailyEligible } from "./queue.js";
import { aiStatus } from "./ai/index.js";
import { Invalid, shanghai } from "./fields.js";

const companies = `x.id,x.name,x.fields,x.sources,x.enabled,x.evidence,x.issues,x.logo is not null as "hasLogo",
 x.updated_at as "updatedAt",(select count(*)::int from jobs j where j.active and j.company_id=x.id) as "jobCount",
 coalesce((select t.status from tasks t where t.company_id=x.id order by t.id desc limit 1),'pending') as status`;
const jobs = `x.id,x.company_id as "companyId",x.fields,x.issues,x.active,x.first_seen as "firstSeen",x.last_seen as "lastSeen",x.source`;
const batches = `x.id,x.kind,x.created_at as "createdAt",a.*`;
const tasks = `x.id,x.company_id as "companyId",(select c.name from companies c where c.id=x.company_id) as name,
 x.status,x.logs,x.error,x.job_count as "jobCount",x.updated_at as "updatedAt"`;
const select = { companies, jobs, batches, tasks };
const aggregate = ` cross join lateral (select count(*)::int as total,coalesce(sum(job_count),0)::int as "jobCount",
 count(*) filter(where status='success')::int as success,
 count(*) filter(where status='failed')::int as failed,
 count(*) filter(where status='partial')::int as partial,
 count(*) filter(where status='pending')::int as pending,
 count(*) filter(where status='running')::int as running
 from tasks where batch_id=x.id) a`;
export type Kind = keyof typeof select;
export function integer(v: unknown) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647)
    throw new Invalid("编号或页码错误");
  return n;
}
function selection(
  kind: Kind,
  q: Record<string, string>,
  download = false,
  id?: number,
) {
  const args: unknown[] = [];
  const add = (v: unknown) => "$" + args.push(v);
  const where: string[] = [];
  let cols = select[kind],
    from = kind + " x";
  if (id) where.push("x.id=" + add(id));
  if (kind === "batches") from += aggregate;
  if (kind === "tasks") {
    where.push("x.batch_id=" + add(integer(q.batchId)));
    if (q.status) where.push("x.status=" + add(q.status));
    if (q.q)
      where.push(
        "x.company_id in (select id from companies where name ilike " +
          add("%" + q.q + "%") +
          ")",
      );
  }
  if (kind === "jobs" || kind === "companies") {
    if (q.q)
      where.push(
        (kind === "jobs"
          ? `concat_ws(' ',x.fields->>'岗位名称',x.fields->>'公司',x.fields->>'地点')`
          : `concat_ws(' ',x.name,x.input_name,x.fields->>'名称')`) +
          " ilike " +
          add("%" + q.q + "%"),
      );
    if (q.review === "1") where.push("cardinality(x.issues)>0");
    if (q.strict === "1") where.push("cardinality(x.issues)=0");
    if (q.batchId) {
      const batch = add(integer(q.batchId));
      where.push(
        kind === "jobs"
          ? `exists(select 1 from task_jobs r join tasks t on t.id=r.task_id where r.job_id=x.id and t.batch_id=${batch})`
          : `exists(select 1 from tasks t where t.company_id=x.id and t.batch_id=${batch})`,
      );
    }
  }
  if (kind === "companies" && download) cols += ",x.logo";
  if (kind === "jobs") {
    cols += id ? `,x.raw->>'text' as raw` : `,'' as raw`;
    if (q.companyId) where.push("x.company_id=" + add(integer(q.companyId)));
    if (q.type) where.push(`x.fields->>'工作类型'=` + add(q.type));
    if (q.category) where.push(`x.fields->>'一级分类'=` + add(q.category));
    if(q.active==="lead")where.push("'仅列表摘要'=any(x.issues)");
    if(q.active==="0")where.push("not x.active and not ('仅列表摘要'=any(x.issues))");
    if(q.active==="1")where.push("x.active");
    if (q.since) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(q.since))
        throw new Invalid("日期格式错误");
      where.push("x.first_seen>=" + add(q.since + "T00:00:00+08:00"));
    }
  }
  if (where.length) from += " where " + where.join(" and ");
  const size = Math.min(200, integer(q.size || 20)),
    page = integer(q.page || 1);
  const order =
    kind === "tasks"
      ? "x.id"
      : kind === "jobs"
        ? "x.first_seen desc,x.id desc"
        : "x.id desc";
  const limit =
    id || download ? "" : ` limit ${size} offset ${(page - 1) * size}`;
  return {
    sql: `select ${cols} from ${from} order by ${order}${limit}`,
    from,
    args,
  };
}
export async function* exportJobs(q: Record<string, string>) {
  const { sql, args } = selection("jobs", q, true);
  const c = await db.connect();
  try {
    await c.query("begin read only");
    await c.query("declare job_export no scroll cursor for " + sql, args);
    for (;;) {
      const { rows } = await c.query("fetch 300 from job_export");
      if (!rows.length) break;
      yield* rows;
    }
  } finally {
    try {
      await c.query("rollback");
    } finally {
      c.release();
    }
  }
}
export async function list(
  kind: Kind,
  q: Record<string, string>,
  download = false,
  id?: number,
) {
  const { sql, args, from } = selection(kind, q, download, id);
  const result = await db.query(sql, args);
  const total =
    id || download
      ? result.rows.length
      : (await db.query("select count(*)::int as total from " + from, args))
          .rows[0].total;
  return { items: result.rows, total };
}
export async function one(kind: Kind, id: number) {
  const { items } = await list(kind, {}, false, id);
  if (!items.length) throw new Invalid("记录不存在");
  return items[0];
}
export async function overview() {
  const date = shanghai().date;
  const [counts, schedule, batches, trend] = await Promise.all([
    db.query(
      `select count(*)::int as companies,count(*) filter(where enabled)::int as enabled,count(*) filter(where ${dailyEligible})::int as adapted,
   count(*) filter(where cardinality(issues)>0)::int as "reviewCompanies",
   (select count(*)::int from jobs where active) as jobs,
   (select count(*)::int from jobs where active and cardinality(issues)>0) as "reviewJobs",
   (select count(*)::int from jobs where first_seen>=$1) as "newToday" from companies`,
      [date + "T00:00:00+08:00"],
    ),
    db.query(scheduleSql),
    list("batches", { size: "6" }),
    db.query(
      `select day::date::text as date,count(j.id)::int as count from generate_series($1::date-6,$1::date,'1 day'::interval) day
   left join jobs j on j.first_seen>=day::timestamp at time zone 'Asia/Shanghai' and j.first_seen<(day::timestamp+interval '1 day') at time zone 'Asia/Shanghai'
   group by day order by day`,
      [date],
    ),
  ]);
  return {
    ...counts.rows[0],
    schedule: schedule.rows[0],
    batches: batches.items,
    trend: trend.rows,
    ai: aiStatus(),
  };
}
