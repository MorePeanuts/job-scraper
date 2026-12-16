import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";

test(
  "后台配置按网关绑定、密钥不回显，草稿与执行中任务相互隔离",
  { skip: process.env.DB_CHECK !== "1" },
  async (t) => {
    const schema = "zc_settings_" + randomUUID().replaceAll("-", "");
    const key = randomUUID();
    Object.assign(process.env, {
      PGOPTIONS: "-c search_path=" + schema,
      AI_PROVIDER: "deepseek",
      DEEPSEEK_API_KEY: "initial",
      RESPONSES_BASE_URL: "https://example.org/v1",
      RESPONSES_API_KEY: "",
      SETTINGS_SECRET: randomUUID(),
      MAX_JOBS_PER_SOURCE: "5000",
    });
    const { db, migrate } = await import("../src/db.js");
    const { settingsRoutes } = await import("../src/settings.js");
    const { withRuntime, runtime } = await import("../src/runtime.js");
    const { aiStatus } = await import("../src/ai/client.js");
    const { maxJobs } = await import("../src/crawl/platforms.js");
    const app = Fastify();
    const data = {
      model: "deepseek-flash",
      contextLength: 8192,
      reasoningEffort: "medium",
      key,
      provider: "responses",
      baseUrl: "https://example.org/v1/responses",
      timeoutMs: 90000,
      concurrency: 3,
      search: false,
      version: 0,
    };
    try {
      await db.query("create schema " + schema);
      assert.equal(
        (await db.query("select current_schema() as name")).rows[0].name,
        schema,
      );
      await migrate();
      await settingsRoutes(app);
      const before = runtime();
      const mock = t.mock.method(
        globalThis,
        "fetch",
        async (url: string, init: RequestInit) => {
          assert.equal(url, "https://example.org/v1/responses");
          assert.equal(
            new Headers(init.headers).get("authorization"),
            "Bearer " + key,
          );
          const payload = JSON.parse(String(init.body));
          assert.deepEqual(payload.reasoning, { effort: "medium" });
          assert.equal(payload.stream, true);
          assert.deepEqual(payload.input, [
            {
              type: "message",
              role: "user",
              content: [
                { type: "input_text", text: '仅返回 JSON 对象 {"ok":true}' },
              ],
            },
          ]);
          assert.ok(!("contextLength" in payload));
          return Response.json({ output_text: '{"ok":true}' });
        },
      );
      const probe = await app.inject({
        method: "POST",
        url: "/api/settings/test",
        payload: data,
      });
      assert.equal(probe.statusCode, 200);
      assert.equal(mock.mock.callCount(), 1);
      assert.equal(aiStatus().provider, "deepseek");
      const put = (payload: object) =>
        app.inject({ method: "PUT", url: "/api/settings/ai", payload });
      const saved = await put(data);
      assert.equal(saved.statusCode, 200);
      assert.equal(saved.json().ai.responses.hasKey, true);
      assert.equal(saved.body.includes(key), false);
      assert.equal(
        (
          await db.query("select config::text from admin_settings")
        ).rows[0].config.includes(key),
        false,
      );
      assert.equal((await put(data)).statusCode, 400);
      const edit = { ...data, key: "", version: 1 };
      const changed = await put({ ...edit, baseUrl: "https://127.0.0.1/v1" });
      assert.equal(changed.statusCode, 400);
      assert.equal(
        (await put({ ...edit, baseUrl: "https://1.1.1.1/v1" })).statusCode,
        400,
      );
      assert.equal((await put(edit)).statusCode, 200);
      assert.equal(runtime().responses.key, key);
      assert.equal(runtime().responses.contextLength, 8192);
      assert.equal(runtime().responses.reasoningEffort, "medium");
      assert.equal(
        (
          await put({
            ...edit,
            provider: "deepseek",
            reasoningEffort: "medium",
            contextLength: null,
            version: 2,
          })
        ).statusCode,
        400,
      );
      assert.equal(
        (await put({ ...edit, contextLength: -1, version: 2 })).statusCode,
        400,
      );
      const updated = await app.inject({
        method: "PUT",
        url: "/api/settings/crawl",
        payload: { ...runtime().crawl, maxJobs: 2, version: 2 },
      });
      assert.equal(updated.statusCode, 200);
      assert.equal(maxJobs(), 2);
      assert.equal(aiStatus().provider, "responses");
      await withRuntime(before, async () => {
        await Promise.resolve();
        assert.equal(maxJobs(), 5000);
        assert.equal(aiStatus().provider, "deepseek");
      });
      const reset = await app.inject({
        method: "POST",
        url: "/api/settings/reset",
        payload: { version: 3, group: "ai" },
      });
      assert.equal(reset.json().ai.responses.hasKey, false);
      assert.equal(aiStatus().provider, "deepseek");
      assert.equal(maxJobs(), 2);
    } finally {
      await app.close();
      await db.query("drop schema " + schema + " cascade");
      await db.end();
    }
  },
);
