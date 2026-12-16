import { extract } from "./crawl/normalize.js";
import { deployed, withRuntime, runtime } from "./runtime.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { db, transaction, refreshCampusCount } from "./db.js";
import { fieldsOf, isOpen, issues, shanghai } from "./fields.js";
import { claim, hold, recover, tick, type TaskHandle } from "./queue.js";
import { postingKeys, mirrorKey, sameExcerpt } from "./crawl/announcements.js";
import { collect } from "./engine/index.js";
import { publicFetch } from "./crawl/index.js";
import { aiStatus, ask, research } from "./ai/index.js";
import type { Fields, RawJob, CrawlResult } from "./contracts.js";
import { imagePng } from "./import.js";

type Log = (s: string) => void;
function message(e: unknown) {
  return e instanceof Error ? e.message.slice(0, 600) : "执行异常";
}
function hash(s: string) {
  return createHash("sha256").update(s).digest("hex");
}
function fingerprint(job: RawJob) {
  return hash("v4:" + JSON.stringify(job));
}
function key(job: RawJob) {
  return hash(job.id || job.url);
}
// Retry discovery only for auto-selected sites after a fully failed run.
// Keep operator-provided addresses intact and bound model use during outages.
export async function shouldRediscover(t: TaskHandle) {
  const {
    rows: [row],
  } = await db.query(
    `select p.status='failed' and c.updated_at<=p.updated_at and cardinality(c.sources) between 1 and 7
      and not exists (
        select from unnest(c.sources) u where not exists (
          select from tasks h, unnest(h.logs) entry where h.company_id=c.id
            and substring(entry from 7) = 'AI 选择 · '||u
        )
      )
      and not exists (
        select from tasks h, unnest(h.logs) entry where h.company_id=c.id
          and h.updated_at>now()-interval '24 hours' and entry like '%重新检索招聘入口%'
      ) as retry
     from companies c join tasks p on p.company_id=c.id where c.id=$1 and p.id<$2
     order by p.id desc limit 1`,
    [t.company_id, t.id],
  );
  return row?.retry === true;
}
async function profile(t: TaskHandle, log: Log) {
  const {
    rows: [company],
  } = await db.query(
    "select *,logo is not null as has_logo from companies where id=$1",
    [t.company_id],
  );
  const rediscover =
    company.sources.length &&
    aiStatus().configured &&
    (await shouldRediscover(t));
  if (company.researched && company.sources.length && !rediscover)
    return company;
  if (rediscover) log("上轮自动入口全部失败，重新检索招聘入口");
  log("正在调查企业资料与招聘入口");
  const result = await research(
    company.name,
    rediscover ? {} : company.fields,
    log,
    rediscover ? [] : company.sources,
  );
  let logo: Buffer | undefined;
  if (!company.has_logo && result.logoUrl) {
    try {
      const r = await publicFetch(result.logoUrl);
      if (!r.ok) throw Error(String(r.status));
      logo = await imagePng(Buffer.from(await r.arrayBuffer()));
    } catch {
      log("未能获取图样，请在企业详情上传图片");
    }
  }
  return transaction(async (c) => {
    await hold(c, t);
    const {
      rows: [current],
    } = await c.query(
      "select *,logo is not null as has_logo from companies where id=$1 for update",
      [t.company_id],
    );
    const existingFields = Object.fromEntries(
      Object.entries(current.fields as Fields).filter(([, v]) => v),
    );
    const fields = fieldsOf({ ...result.fields, ...existingFields }, "company");
    const name = fields.公司全称 || current.name;
    const sources =
      rediscover && isDeepStrictEqual(current.sources, company.sources)
        ? [...new Set([...current.sources, ...result.sources])].slice(0, 8)
        : current.sources.length
          ? current.sources
          : result.sources;
    if (name !== current.name)
      await c.query(
        `update jobs set fields=fields||jsonb_build_object('公司',$2::text) where company_id=$1`,
        [current.id, name],
      );
    const errors = issues(fields, "company", !!logo || current.has_logo);
    if (!sources.length) errors.push("招聘入口");
    return (
      await c.query(
        `update companies set fields=$2,name=$3,sources=$4,logo=coalesce(logo,$5),issues=$6,evidence=$7,researched=$8,updated_at=now() where id=$1 returning *`,
        [
          current.id,
          fields,
          name,
          sources,
          logo,
          errors,
          result.evidence,
          !!sources.length && !!fields.公司简介,
        ],
      )
    ).rows[0];
  });
}

export async function persist(
  t: TaskHandle,
  url: string,
  result: CrawlResult,
  log: Log,
) {
  const id = t.company_id;
  const {
    rows: [source],
  } = await db.query("select * from sources where company_id=$1 and url=$2", [
    id,
    url,
  ]);
  const {
    rows: [{ name }],
  } = await db.query("select name from companies where id=$1", [id]);
  const { rows: known } = await db.query(
    "select external_key,fingerprint,fields from jobs where company_id=$1 and source=$2",
    [id, url],
  );
  const existing = new Map(known.map((row) => [row.external_key, row]));
  const previous = new Set<string>();
  const excerpts = new Map<string, RawJob[]>();
  if (
    result.jobs.length &&
    ["list", "article", "json-ld", "spider"].includes(String(result.rule.kind))
  ) {
    const { rows } = await db.query(
      "select j.raw,j.fields->>'地点' as location from task_jobs b join jobs j on b.job_id=j.id where b.task_id=$1 and j.source<>$2",
      [t.id, url],
    );
    for (const { raw, location } of rows) {
      for (const k of postingKeys(raw)) previous.add(hash(k));
      if (!location) continue;
      const group = mirrorKey(raw, location);
      if (!excerpts.has(group)) excerpts.set(group, []);
      excerpts.get(group)!.push(raw);
    }
  }
  const fresh = previous.size
    ? result.jobs.filter((j) => {
        if (postingKeys(j).some((k) => previous.has(hash(k)))) return false;
        const location = extract(name, j).地点;
        return (
          !location ||
          !excerpts
            .get(mirrorKey(j, location))
            ?.some((old) => sameExcerpt(old, j))
        );
      })
    : result.jobs;
  const unique = new Map(
    fresh.filter((j) => j.title?.trim() && j.url).map((j) => [key(j), j]),
  );
  const jobs = [...unique.values()];
  let warning = result.warning ?? "";
  if (fresh.length !== result.jobs.length)
    warning = [
      warning,
      "已排除跨入口重复岗位 " +
        (result.jobs.length - fresh.length) +
        " 条，暂停判断下架",
    ]
      .filter(Boolean)
      .join("；");
  else if (!jobs.length && source?.last_complete_count)
    warning = "已知来源突然返回空列表，保留现有岗位";
  else if (
    source?.last_complete_count >= 10 &&
    jobs.length < source.last_complete_count * 0.5
  )
    warning = "岗位数下降超过一半，请核实目录覆盖";
  else if (result.jobs.length !== jobs.length)
    warning = "列表存在重复或缺少标题、链接，暂停判断下架";
  const complete = result.complete && !warning;
  if (!complete && !warning) warning = "目录未采集完整";
  const changed = jobs.filter((j) => {
    const old = existing.get(key(j));
    return !old || old.fingerprint !== fingerprint(j);
  });
  const values = changed.map((job) => extract(name, job));
  const mapped = new Map(changed.map((j, i) => [key(j), values[i]]));
  log(
    `${jobs.length} 条岗位，${changed.length} 条需要解析，${jobs.length - changed.length} 条复用历史字段`,
  );
  await transaction(async (c) => {
    await hold(c, t);
    const {
      rows: [owner],
    } = await c.query(
      "select name,sources from companies where id=$1 for update",
      [id],
    );
    if (!owner.sources.includes(url)) throw Error("采集期间入口已移除");
    const { rows: overrides } = await c.query(
      "select external_key,overrides from jobs where company_id=$1 and source=$2",
      [id, url],
    );
    const locked = new Map(overrides.map((r) => [r.external_key, r.overrides]));
    // Retrying a recovered lease must not count a second absence for the same run.
    if (
      (
        await c.query("select 1 from source_runs where task_id=$1 and url=$2", [
          t.id,
          url,
        ])
      ).rowCount
    )
      return;
    const rows = jobs.map((raw) => {
      const k = key(raw);
      const fields: Fields = {
        ...(mapped.get(k) ?? existing.get(k)?.fields),
        ...locked.get(k),
        公司: owner.name,
      };
      return {
        k,
        fp: fingerprint(raw),
        fields,
        raw,
        issues: issues(fields, "job"),
        active: isOpen(fields),
      };
    });
    for (let i = 0; i < rows.length; i += 300) {
      await c.query(
        `with saved as (
     insert into jobs(company_id,source,external_key,fingerprint,fields,raw,issues,active)
     select $1,$2,k,fp,fields,raw,issues,active from jsonb_to_recordset($3) as r(k text,fp text,fields jsonb,raw jsonb,issues text[],active boolean)
     on conflict(company_id,source,external_key) do update set last_seen=now(),misses=0,active=excluded.active,
     fingerprint=excluded.fingerprint,fields=excluded.fields,raw=excluded.raw,issues=excluded.issues returning id
   ) insert into task_jobs(task_id,job_id) select $4,id from saved on conflict do nothing`,
        [
          id,
          url,
          JSON.stringify(rows.slice(i, i + 300)).replaceAll("\\u0000", ""),
          t.id,
        ],
      );
    }
    if (complete)
      await c.query(
        `update jobs set misses=misses+1,active=misses<1 where company_id=$1 and source=$2 and active
    and not exists(select from task_jobs where task_id=$3 and job_id=jobs.id)`,
        [id, url, t.id],
      );
    await c.query(
      `insert into source_runs(task_id,url,rule,complete,count,warning) values($1,$2,$3,$4,$5,$6)
     on conflict(task_id,url) do update set rule=$3,complete=$4,count=$5,warning=$6`,
      [t.id, url, result.rule, complete, jobs.length, warning],
    );
    if (
      complete &&
      result.rule.kind === "spider" &&
      result.rule.version !== source?.rule?.version
    ) {
      const published = await c.query(
        "update crawler_versions set published=true where id=$1 and task_id=$2 and passed and url=$3 and code=$4",
        [result.rule.version, t.id, url, result.rule.code],
      );
      if (published.rowCount !== 1)
        throw Error("找不到对应的已验证版本，取消发布");
    }
    if (complete)
      await c.query(
        `insert into sources(company_id,url,rule,last_complete_count) values($1,$2,$3,$4)
    on conflict(company_id,url) do update set rule=$3,last_complete_count=$4`,
        [id, url, result.rule, jobs.length],
      );
    await c.query(
      "update tasks set job_count=(select count(*) from task_jobs where task_id=$1) where id=$1",
      [t.id],
    );
    await refreshCampusCount(c, id);
  });
  return { warning, count: jobs.length, complete };
}
export async function execute(t: TaskHandle) {
  const coding =
    t.kind === "import" || t.kind === "retry" || t.kind === "maintenance";
  if (coding) return processTask(t, true);
  // Even if an adapter accidentally calls the AI client, a scheduled task
  // never receives either provider's secret or access to model search.
  const settings = runtime();
  return withRuntime(
    {
      ...settings,
      deepseek: { ...settings.deepseek, key: undefined, search: false },
      responses: { ...settings.responses, key: undefined, search: false },
    },
    () => processTask(t, false),
  );
}
async function processTask(t: TaskHandle, coding: boolean) {
  const logs = t.logs;
  const pulse = () =>
    db
      .query(
        "update tasks set logs=$3,updated_at=now() where id=$1 and lease=$2",
        [t.id, t.lease, logs],
      )
      .catch((e) => console.error(message(e)));
  const timer = setInterval(pulse, 10000);
  const log: Log = (s) => {
    logs.push(shanghai().time + " " + s.slice(0, 600));
    if (logs.length > 140) logs.splice(1, 1);
  };
  let ok = 0;
  const warnings: string[] = [];
  const repairs: string[] = [];
  try {
    log(coding ? "开发维护模式 · 验证后发布" : "日常执行模式 · 禁用模型调用");
    const company = coding
      ? await profile(t, log)
      : (
          await db.query("select id,name,sources from companies where id=$1", [
            t.company_id,
          ])
        ).rows[0];
    if (!company.sources.length)
      throw new Error("未确认招聘入口，请在企业详情补充网址后重试");
    const verified =
      t.kind === "daily"
        ? new Set(
            (
              await db.query("select url from sources where company_id=$1", [
                t.company_id,
              ])
            ).rows.map((r) => r.url),
          )
        : undefined;
    for (const url of company.sources) {
      if (verified && !verified.has(url)) {
        log("跳过未发布入口 · " + url);
        continue;
      }
      if (
        t.repair_urls?.length &&
        !t.repair_urls.includes(url) &&
        !logs.some((l) => l.includes("AI 选择 · " + url))
      )
        continue;
      try {
        const done = (
          await db.query(
            "select complete,count,warning from source_runs where task_id=$1 and url=$2",
            [t.id, url],
          )
        ).rows[0];
        if (done) {
          if (done.count || done.complete) ok++;
          if (done.warning) {
            warnings.push(done.warning);
            if (t.kind === "daily") repairs.push(url);
          }
          continue;
        }
        log("采集 " + url);
        await pulse();
        const {
          rows: [stored],
        } = await db.query(
          "select rule,last_complete_count from sources where company_id=$1 and url=$2",
          [company.id, url],
        );
        const input = {
          company: company.name,
          url,
          log,
          rule: stored?.rule,
          ask: coding && aiStatus().configured ? ask : undefined,
        };
        if (stored?.rule?.kind === "spider")
          log("复用爬虫版本 #" + stored.rule.version);
        const result = await collect(
          input,
          stored?.last_complete_count ?? 0,
          async (a) => {
            const {
              rows: [version],
            } = await db.query(
              "insert into crawler_versions(task_id,url,code,report,count,passed) values($1,$2,$3,$4,$5,$6) returning id",
              [t.id, url, a.code, a.report, a.count, a.passed],
            );
            return version.id;
          },
        );
        const saved = await persist(t, url, result, log);
        if (saved.complete || saved.count) ok++;
        if (saved.complete && !isDeepStrictEqual(result.rule, stored?.rule))
          log(
            "已验证并保存采集规则 · " +
              (result.rule.code
                ? "AI 代码 " + hash(String(result.rule.code)).slice(0, 10)
                : String(result.rule.kind || "列表")),
          );
        if (saved.warning) {
          if (t.kind === "daily") repairs.push(url);
          warnings.push(saved.warning);
          log(saved.warning);
        }
      } catch (e) {
        if (t.kind === "daily") repairs.push(url);
        const msg = message(e);
        log(msg);
        warnings.push(msg);
      }
    }
  } catch (e) {
    warnings.push(
      (e as { code?: string }).code === "23505"
        ? "调研得到的全称已存在，请核对重名企业"
        : message(e),
    );
  } finally {
    clearInterval(timer);
  }
  const status = !ok ? "failed" : warnings.length ? "partial" : "success";
  await transaction(async (c) => {
    await hold(c, t);
    if (repairs.length) {
      const {
        rows: [b],
      } = await c.query(
        "insert into batches(kind) values('maintenance') returning id",
      );
      await c.query(
        "insert into tasks(batch_id,company_id,repair_urls) values($1,$2,$3)",
        [b.id, t.company_id, repairs],
      );
      log("异常入口已移交独立维护任务 #" + b.id);
    }
    await c.query(
      `update tasks set status=$3,logs=$4,error=$5,updated_at=now(),lease=null where id=$1 and lease=$2`,
      [t.id, t.lease, status, logs, warnings.join("；")],
    );
  });
}
export function start() {
  let stopping = false;
  const loop = async (slot: number) => {
    while (!stopping) {
      try {
        if (slot === 0) {
          await recover();
          await tick();
        } else if (slot <= deployed().crawl.workers) {
          const task = await claim();
          if (task) {
            await withRuntime(deployed(), () => execute(task));
            continue;
          }
        }
      } catch (e) {
        console.error(message(e));
      }
      await wait(slot === 0 ? 20000 : 1500);
    }
  };
  // Idle slots do not query the database. Lowering concurrency lets current jobs finish.
  for (let i = 0; i <= 16; i++) void loop(i);
  return () => {
    stopping = true;
  };
}
