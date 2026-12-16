import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// This integration check uses a unique schema, never the application's tables.
test(
  "定时并发防重，完整性保护和两次缺失下架，租约重放不重复记缺失，恢复在聘",
  { skip: process.env.DB_CHECK !== "1" },
  async () => {
    const schema = "zc_test_" + randomUUID().replaceAll("-", "");
    process.env.PGOPTIONS = "-c search_path=" + schema;
    process.env.AI_PROVIDER = "offline";
    const { db, migrate } = await import("../src/db.js");
    const { submit, claim, tick, runNow } = await import("../src/queue.js");
    const { persist, shouldRediscover, execute } =
      await import("../src/worker.js");
    try {
      await db.query("create schema " + schema);
      assert.equal(
        (await db.query("select current_schema() as name")).rows[0].name,
        schema,
      );
      await migrate();
      const url = "https://example.org/jobs";
      await submit(
        ["A", "B"].map((name) => ({ name, fields: {}, sources: [url] })),
      );
      await db.query("update companies set enabled=false where name='B'");
      const a = await claim(),
        b = await claim();
      assert.ok(a && b);
      const failed = await db.query(
        "with b as (insert into batches(kind) values('manual') returning id) insert into tasks(batch_id,company_id,status,logs) select id,$1,'failed',$2 from b returning id",
        [a.company_id, ["09:30 AI 选择 · " + url]],
      );
      const check = { ...a, id: failed.rows[0].id + 1 };
      assert.equal(await shouldRediscover(check), true);
      await db.query(
        "update tasks set logs=array_append(logs,'09:40 重新检索招聘入口') where id=$1",
        [failed.rows[0].id],
      );
      assert.equal(await shouldRediscover(check), false);
      await db.query("update tasks set logs='{}' where id=$1", [
        failed.rows[0].id,
      ]);
      assert.equal(await shouldRediscover(check), false);
      await db.query("delete from tasks where id=$1", [failed.rows[0].id]);
      assert.equal(await tick(), undefined);
      await db.query("update schedule set enabled=true,time='06:00'");
      const d = new Date("2030-01-03T22:00:00Z");
      assert.equal(await tick(d), undefined);
      await db.query("insert into batches(kind) values('manual')");
      await db.query(
        "insert into tasks(batch_id,company_id,status) select (select max(id) from batches),id,'success' from companies",
      );
      assert.equal(await tick(d), undefined);
      await db.query(
        "insert into sources(company_id,url,rule) values($1,$2,'{}')",
        [a.company_id, url],
      );
      const daily = (await Promise.all([tick(d), tick(d)])).filter(Boolean);
      assert.equal(daily.length, 1);
      assert.equal(daily[0]?.total, 1);
      assert.equal(await claim(), undefined);
      const data = [1, 2].map((id) => ({
        id: String(id),
        title: "软件开发" + id,
        url: url + "/" + id,
        text: "岗位职责与任职要求",
        fields: { 工作类型: "校招" },
      }));
      const save = async (handle: typeof a, n: number, complete = true) => {
        await persist(
          handle!,
          url,
          { jobs: data.slice(0, n), complete, rule: { kind: "list" } },
          () => {},
        );
      };
      const finish = async () => {
        await db.query(
          "update tasks set status='success' where status='running'",
        );
        if (
          !(await db.query("select 1 from tasks where status='pending'"))
            .rowCount
        )
          await runNow(a.company_id);
        return (await claim())!;
      };
      const state = async () =>
        (
          await db.query(
            "select misses,active from jobs where fields->>'岗位名称'='软件开发2'",
          )
        ).rows[0];
      await save(a, 2);
      await save(await finish(), 1, false);
      await save(await finish(), 0);
      assert.deepEqual(await state(), { misses: 0, active: true });
      const first = await finish();
      await save(first, 1);
      await save(first, 1);
      assert.deepEqual(await state(), { misses: 1, active: true });
      await save(await finish(), 1);
      assert.deepEqual(await state(), { misses: 2, active: false });
      await save(await finish(), 2);
      assert.deepEqual(await state(), { misses: 0, active: true });
      assert.equal((await db.query("select * from jobs")).rowCount, 2);
      assert.equal((await db.query("select * from job_history")).rowCount, 4);
      // Broken local program fails before I/O. A daily task should never mutate
      // a published release or apply a second miss. The queued repair is scoped.
      await db.query(
        "update tasks set status='success' where status='running'",
      );
      await db.query("update sources set rule=$1 where company_id=$2", [
        {
          kind: "spider",
          code: 'function* crawl(start){throw Error("old layout")}',
          version: 17,
        },
        a.company_id,
      ]);
      const nextDay = await tick(new Date(d.getTime() + 86400000));
      assert.equal(nextDay?.total, 1);
      const scheduled = await claim();
      assert.ok(scheduled && scheduled.kind === "daily");
      await execute(scheduled);
      const repair = await claim();
      assert.equal(repair?.kind, "maintenance");
      assert.deepEqual(repair?.repair_urls, [url]);
      assert.deepEqual(await state(), { misses: 0, active: true });
      assert.equal(
        (
          await db.query("select rule from sources where company_id=$1", [
            a.company_id,
          ])
        ).rows[0].rule.version,
        17,
      );
      assert.equal(
        (await db.query("select * from crawler_versions")).rowCount,
        0,
      );
    } finally {
      await db.query("drop schema " + schema + " cascade");
      await db.end();
    }
  },
);
