import { db, transaction, type Client } from "./db.js";
import { Invalid, issues, shanghai } from "./fields.js";
import type { Entry } from "./import.js";
import type { Batch } from "./api-types.js";

async function enqueue(c: Client, kind: Batch["kind"], ids: number[]) {
  if (!ids.length) throw new Invalid("没有可执行的企业");
  const {
    rows: [{ id }],
  } = await c.query("insert into batches(kind) values($1) returning id", [
    kind,
  ]);
  await c.query(
    "insert into tasks(batch_id,company_id) select $1, unnest($2::int[])",
    [id, ids],
  );
  return { batchId: id, total: ids.length };
}
export async function submit(entries: Entry[]) {
  return transaction(async (c) => {
    const ids = new Set<number>();
    for (const e of entries) {
      const {
        rows: [old],
      } = await c.query(
        "select * from companies where name=$1 or input_name=$1 order by name=$1 desc limit 1 for update",
        [e.name],
      );
      const fields = { ...old?.fields, ...e.fields };
      const sources = e.sources.length ? e.sources : (old?.sources ?? []);
      const logo = e.logo ?? old?.logo;
      const errors = issues(fields, "company", !!logo);
      if (old) {
        if (
          e.sources.length &&
          old.sources.some((s: string) => !sources.includes(s))
        ) {
          // A repeated upload adds sources. Explicit removal belongs to the company editor.
          sources.push(
            ...old.sources.filter((s: string) => !sources.includes(s)),
          );
        }
        await c.query(
          `update companies set fields=$2,sources=$3,logo=$4,issues=$5,updated_at=now(),researched=false where id=$1`,
          [old.id, fields, sources, logo, errors],
        );
        ids.add(old.id);
      } else {
        const {
          rows: [{ id }],
        } = await c.query(
          `insert into companies(input_name,name,fields,sources,logo,issues) values($1,$1,$2,$3,$4,$5) returning id`,
          [e.name, fields, sources, logo, errors],
        );
        ids.add(id);
      }
    }
    return enqueue(c, "import", [...ids]);
  });
}
async function enabled(c: Client) {
  return (
    await c.query("select id from companies where enabled order by id")
  ).rows.map((r) => r.id);
}
export async function runNow(companyId?: number, batchId?: number) {
  return transaction(async (c) => {
    const ids = batchId
      ? (
          await c.query(
            `select company_id as id from tasks where batch_id=$1 and status in ('failed','partial') order by id`,
            [batchId],
          )
        ).rows.map((r) => r.id)
      : companyId
        ? (
            await c.query("select id from companies where id=$1", [companyId])
          ).rows.map((r) => r.id)
        : await enabled(c);
    return enqueue(c, batchId ? "retry" : "manual", ids);
  });
}

// No repeated paid searches for companies that never produced a working source.
// A partial result with verified jobs also qualifies for the next daily refresh.
export const dailyEligible = `enabled and cardinality(sources)>0 and exists(
 select 1 from tasks t where t.company_id=companies.id and t.status in ('success','partial'))`;
export const scheduleSql =
  'select enabled,time,last_date as "lastDate" from schedule';
export async function tick(now = new Date()) {
  const { date, time } = shanghai(now);
  return transaction(async (c) => {
    const {
      rows: [s],
    } = await c.query(scheduleSql + " for update");
    if (!s.enabled || time < s.time || s.lastDate >= date) return;
    const ids = (
      await c.query(
        "select id from companies where " + dailyEligible + " order by id",
      )
    ).rows.map((r) => r.id);
    if (!ids.length) return;
    await c.query("update schedule set last_date=$1", [date]);
    return enqueue(c, "daily", ids);
  });
}
export type TaskHandle = {
  kind:Batch["kind"];
  repair_urls:string[];
  id: number;
  company_id: number;
  lease: string;
  logs: string[];
};
export async function claim(): Promise<TaskHandle | undefined> {
  return transaction(async (c) => {
    // Lock the company too so that two batches can never run it concurrently.
    const {
      rows: [row],
    } =
      await c.query(`select t.id from tasks t join companies c on c.id=t.company_id
    where t.status='pending' and not exists(select 1 from tasks a where a.company_id=t.company_id and a.status='running')
    order by t.id limit 1 for update of t,c skip locked`);
    if (!row) return;
    return (
      await c.query(
        `update tasks set status='running',lease=gen_random_uuid(),updated_at=now() where id=$1 returning *, (select kind from batches where id=tasks.batch_id) as kind`,
        [row.id],
      )
    ).rows[0];
  });
}
export async function recover() {
  await db.query(
    `update tasks set status='pending', lease=null,logs=array_append(logs,'上次执行中断，已重新排队') where status='running' and updated_at<now()-interval '3 minutes'`,
  );
}
export async function hold(c: Client, t: TaskHandle) {
  const { rowCount } = await c.query(
    `select id from tasks where id=$1 and lease=$2 and status='running' for update`,
    [t.id, t.lease],
  );
  if (!rowCount) throw new Error("任务已被重新分配");
}
