import { fileURLToPath } from "node:url";
import { timingSafeEqual, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import Fastify, { type FastifyRequest, type FastifyReply } from "fastify";
import multipart from "@fastify/multipart";
import serve from "@fastify/static";
import { z } from "zod";
import { db, migrate, transaction, refreshCampusCount } from "./db.js";
import { Invalid, fieldsOf, isOpen, issues, webUrl, shanghai } from "./fields.js";
import { imagePng, readEntries } from "./import.js";
import { workbook, jobDownload } from "./export.js";
import { categories, enums, jobHeaders, companyHeaders } from "./catalog.js";
import { integer, one, list, overview, exportJobs } from "./queries.js";
import { submit, runNow, scheduleSql } from "./queue.js";
import { start } from "./worker.js";
import { settingsRoutes } from "./settings.js";

const app = Fastify({ bodyLimit: 4 * 1024 * 1024 });
const admin = process.env.ADMIN_PASSWORD;
if (!admin || admin === "GENERATE_SECRET")
  throw new Error("请先设置 ADMIN_PASSWORD");
const digest = (s: string) => createHash("sha256").update(s).digest();
const auth = digest(
  "Basic " + Buffer.from("admin:" + admin).toString("base64"),
);
app.addHook("onRequest", async (r, reply) => {
  if (r.url === "/health") return;
  reply
    .header("X-Content-Type-Options", "nosniff")
    .header("X-Frame-Options", "DENY")
    .header("Cache-Control", "no-store");
  if (!timingSafeEqual(digest(r.headers.authorization ?? ""), auth))
    return reply
      .header("WWW-Authenticate", 'Basic realm="Zhicai", charset="UTF-8"')
      .code(401)
      .send({ message: "需要管理员登录" });
  if (
    !["GET", "HEAD"].includes(r.method) &&
    ((r.headers.origin &&
      (!URL.canParse(r.headers.origin) ||
        new URL(r.headers.origin).host !== r.headers.host)) ||
      r.headers["sec-fetch-site"] === "cross-site")
  )
    return reply.code(403).send({ message: "不允许跨站写入" });
});
app.setErrorHandler(
  (e: Error & { code?: string; statusCode?: number }, r, reply) => {
    if (e instanceof z.ZodError)
      return reply.code(400).send({ message: "提交内容格式不正确" });
    if (e.code === "23505")
      return reply.code(409).send({ message: "企业名称重复，请核实后重试" });
    if (e.statusCode && e.statusCode < 500)
      return reply.code(e.statusCode).send({ message: e.message });
    console.error(r.method, r.routeOptions.url, e.message);
    reply.code(500).send({ message: "服务器处理失败，请查看服务日志" });
  },
);
await app.register(multipart, {
  limits: { files: 1, fileSize: 16 * 1024 * 1024 },
});
const root = fileURLToPath(new URL("./web", import.meta.url));
if (existsSync(root)) await app.register(serve, { root });
const id = (r: FastifyRequest) => integer((r.params as { id: string }).id);
const query = (r: FastifyRequest) =>
  z.record(z.string(), z.string()).parse(r.query);
async function upload(r: FastifyRequest) {
  const f = await r.file();
  if (!f) throw new Invalid("请选择文件");
  return { file: await f.toBuffer(), filename: f.filename };
}
function excel(
  reply: FastifyReply,
  filename: string,
  bytes: Buffer | NodeJS.ReadableStream,
) {
  return reply
    .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    .header(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" + encodeURIComponent(filename + ".xlsx"),
    )
    .send(bytes);
}
app.get("/health", async () => {
  await db.query("select 1");
  return { ok: true };
});
app.get("/api/catalog", async () => ({
  companyHeaders,
  jobHeaders,
  enums,
  categories,
}));
app.get("/api/overview", overview);
for (const kind of ["jobs", "companies", "batches"] as const) {
  app.get("/api/" + kind, async (r) => list(kind, query(r)));
  app.get("/api/" + kind + "/:id", async (r) => one(kind, id(r)));
}
app.get("/api/batches/:id/tasks", async (r) =>
  list("tasks", { ...query(r), batchId: String(id(r)) }),
);
app.get("/api/tasks/:id/rules", async (r) => {
  const result = await db.query(
    `with endpoints as (
        select url from source_runs where task_id=$1
        union select url from crawler_versions where task_id=$1
      )
      select e.url,r.rule->>'kind' as kind,r.rule->>'code' as code,
        r.rule->>'detail' as detail,r.rule->>'next' as next,
        coalesce(r.complete,false) as complete,coalesce(r.count,0) as count,r.warning,
        (r.rule->>'version')::int as version,(s.rule->>'version')::int as "activeVersion",
        prior.code as "previousCode",history.trials
      from endpoints e join tasks t on t.id=$1
      left join source_runs r on r.task_id=t.id and r.url=e.url
      left join sources s on s.company_id=t.company_id and s.url=e.url
      left join lateral (
        select v.rule->>'code' as code from source_runs v
        join tasks old on old.id=v.task_id
        where old.company_id=t.company_id and v.url=e.url and v.complete and v.task_id<t.id
        order by v.task_id desc limit 1
      ) prior on true
      left join lateral (
        select coalesce(json_agg(json_build_object('id',v.id,'code',v.code,'report',v.report,
         'count',v.count,'published',v.published,'passed',v.passed) order by v.id),'[]') as trials
        from crawler_versions v where v.task_id=t.id and v.url=e.url
      ) history on true
      order by e.url`, [id(r)],
  );
  return result.rows;
});
app.get("/api/companies/:id/logo", async (r, reply) => {
  const result = await db.query("select logo from companies where id=$1", [
    id(r),
  ]);
  const pic = result.rows[0]?.logo;
  if (!pic) return reply.code(404).send({ message: "暂无图片" });
  return reply.type("image/png").send(pic);
});
app.post("/api/companies/:id/logo", async (r) => {
  const { file } = await upload(r);
  const png = await imagePng(file).catch(() => {
    throw new Invalid("无法读取图片，请使用有效的 PNG、JPEG 或 WebP");
  });
  await db.query(
    `update companies set logo=$2,issues=array_remove(issues,'图片'),updated_at=now() where id=$1`,
    [id(r), png],
  );
  return one("companies", id(r));
});
app.post("/api/import", async (r) => {
  if (!r.isMultipart())
    return submit(
      await readEntries(z.object({ text: z.string() }).parse(r.body).text),
    );
  const { file, filename } = await upload(r);
  if (!/\.(xlsx|csv)$/i.test(filename)) throw new Invalid("请选择 XLSX 或 CSV");
  return submit(await readEntries(file, filename));
});
app.post("/api/run", async (r) => {
  const { companyId, batchId, repair } = z
    .object({
      companyId: z.number().int().positive().optional(),
      batchId: z.number().int().positive().optional(),
      repair: z.boolean().optional(),
    })
    .strict()
    .parse(r.body ?? {});
  if (repair && (!companyId || batchId)) throw new Invalid("请指定需要诊断的企业");
  return runNow(companyId, batchId, repair);
});
app.get("/api/schedule", async () => (await db.query(scheduleSql)).rows[0]);
app.put("/api/schedule", async (r) => {
  const { enabled, time } = z
    .object({
      enabled: z.boolean(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    })
    .parse(r.body);
  return (
    await db.query(
      'update schedule set enabled=$1,time=$2 returning enabled,time,last_date as "lastDate"',
      [enabled, time],
    )
  ).rows[0];
});
const changes = z.record(z.string(), z.string().max(100000));
app.patch("/api/companies/:id", async (r) => {
  const input = z
    .object({
      fields: changes.optional(),
      sources: z.array(z.string().refine(webUrl)).max(50).optional(),
      enabled: z.boolean().optional(),
    })
    .parse(r.body);
  await transaction(async (c) => {
    const {
      rows: [old],
    } = await c.query("select * from companies where id=$1 for update", [
      id(r),
    ]);
    if (!old) throw new Invalid("企业不存在");
    const fields = fieldsOf(
      { ...old.fields, ...input.fields },
      "company",
      true,
    );
    const name = fields.公司全称 ?? old.name;
    if (!name) throw new Invalid("公司全称不能为空");
    const sources = [...new Set<string>(input.sources ?? old.sources)];
    if (name !== old.name)
      await c.query(
        `update jobs set fields=fields||jsonb_build_object('公司',$2::text) where company_id=$1`,
        [old.id, name],
      );
    await c.query(
      `update companies set fields=$2,sources=$3,name=$4,enabled=$5,issues=$6,updated_at=now() where id=$1`,
      [
        old.id,
        fields,
        sources,
        name,
        input.enabled ?? old.enabled,
        [
          ...issues(fields, "company", !!old.logo),
          ...(!sources.length ? ["招聘入口"] : []),
        ],
      ],
    );
  });
  return one("companies", id(r));
});
app.patch("/api/jobs/:id", async (r) => {
  const input = z.object({ fields: changes }).parse(r.body);
  await transaction(async (c) => {
    // Match crawler lock order and preserve edits even during a refresh.
    await c.query(
      "select id from companies where id=(select company_id from jobs where id=$1) for update",
      [id(r)],
    );
    const {
      rows: [old],
    } = await c.query("select * from jobs where id=$1 for update", [id(r)]);
    if (!old) throw new Invalid("岗位不存在");
    const fields = fieldsOf(
      { ...old.fields, ...input.fields, 公司: old.fields.公司 },
      "job",
      true,
    );
    if (!fields.岗位名称) throw new Invalid("岗位名称不能为空");
    const locked = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) => v !== (old.fields[k] ?? "")),
    );
    if ("一级分类" in locked || "二级分类" in locked) {
      locked.一级分类 = fields.一级分类 ?? "";
      locked.二级分类 = fields.二级分类 ?? "";
    }
    const active =
      old.misses < 2 &&
      isOpen(fields);
    await c.query(
      "update jobs set fields=$2,overrides=overrides||$3,issues=$4,active=$5 where id=$1",
      [old.id, fields, locked, issues(fields, "job"), active],
    );
    if (active !== old.active || "工作类型" in locked)
      await refreshCampusCount(c, old.company_id);
  });
  return one("jobs", id(r));
});
app.get("/api/template.xlsx", async (_, reply) =>
  excel(reply, "企业名单", await workbook("template")),
);
for (const kind of ["jobs", "companies"] as const) {
  app.get("/api/export/" + kind + ".xlsx", async (r, reply) => {
    if (kind === "jobs")
      return excel(
        reply,
        "岗位信息汇总-" + shanghai().date,
        await jobDownload(exportJobs(query(r))),
      );
    const { items } = await list(kind, query(r), true);
    return excel(
      reply,
      "公司导入模板-" + shanghai().date,
      await workbook("company", items),
    );
  });
}
await migrate();
await settingsRoutes(app);
await app.listen({
  port: 3100,
  host: process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
});
// For read-only verification of a deployment alongside an active worker,
// the API can be started without a second scheduler or queue consumer.
const stop = process.env.DISABLE_WORKERS === "1" ? () => {} : start();
console.log("职采已启动，端口 3100");
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    stop();
    await app.close();
    await db.end();
    process.exit();
  });
