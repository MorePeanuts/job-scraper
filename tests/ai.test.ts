import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { ask } from "../src/ai/client.js";

test("第三方 Responses 网关接受基址或完整路径，读取 message，跳过非答案内容", async () => {
  const saved = { ...process.env };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model, input } = JSON.parse(body);
    res.end(
      JSON.stringify({
        output: [
          { type: "reasoning", summary: [] },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  model,
                  input,
                  url: req.url,
                  auth: req.headers.authorization,
                }),
              },
            ],
          },
        ],
      }),
    );
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    for (const suffix of ["/custom/v1/", "/custom/v1/responses"]) {
      Object.assign(process.env, {
        AI_PROVIDER: "responses",
        RESPONSES_MODEL: "deepseek-flash",
        RESPONSES_API_KEY: "test",
        RESPONSES_BASE_URL: "http://127.0.0.1:" + address.port + suffix,
      });
      assert.deepEqual(await ask("测试"), {
        model: "deepseek-flash",
        input: "测试",
        url: "/custom/v1/responses",
        auth: "Bearer test",
      });
    }
  } finally {
    server.close();
    process.env = saved;
  }
});

import { enrich } from "../src/ai/index.js";

test("岗位按索引补全，保留源站正文与证据，不采信模型捏造的地点、日期及跨行分类", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              items: [
                {
                  index: 1,
                  category: "商务拓展",
                  location: "深圳",
                  type: "实习",
                },
                {
                  index: 0,
                  category: "商务拓展",
                  location: "北京",
                  type: "兼职",
                },
                { index: 2, category: "非法分类" },
              ],
            }),
          },
        },
      ],
    }),
  );
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      AI_PROVIDER: "deepseek",
      DEEPSEEK_API_KEY: "test",
    });
    const url = "https://example.org/jobs";
    const [known, enriched, unknown] = await enrich(
      "测试公司",
      [
        {
          title: "软件开发工程师",
          url,
          text: "服务端\n任职要求：本科及以上",
          fields: {
            地点: "深圳",
            工作类型: "社招",
            发布时间: "2026-12-15T21:00:00Z",
          },
        },
        {
          title: "生态合作专员",
          url,
          text: "商务拓展与合作，上海办公，硕士优先",
        },
        { title: "新星计划", url, text: "面向毕业生，地点待定" },
      ],
      () => {},
    );
    assert.equal(known.岗位职责, "服务端");
    assert.equal(known.学历, "本科");
    assert.equal(known.发布时间, "2026-12-16");
    assert.equal(known.地点, "广东省/深圳市");
    assert.equal(known.二级分类, "软件研发");
    assert.equal(enriched.一级分类, "销售/商务");
    assert.equal(enriched.二级分类, "商务拓展");
    for (const key of ["地点", "学历", "工作类型", "发布时间"])
      assert.ok(!enriched[key]);
    assert.ok(!unknown.二级分类);
  } finally {
    process.env = saved;
  }
});

import { deployment, withRuntime } from "../src/runtime.js";
import { fitsContext, pagePrompt } from "../src/ai/context.js";
test("推理参数匹配两种协议，短上下文保留网页首尾并完整拆分岗位", async (t) => {
  const current = deployment();
  current.provider = "deepseek";
  current.deepseek = {
    ...current.deepseek,
    key: "test",
    model: "deepseek-flash",
    reasoningEffort: "high",
  };
  const received: number[] = [];
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.messages) {
        assert.equal(body.thinking.type, "enabled");
        assert.equal(body.reasoning_effort, "high");
        return Response.json({
          choices: [{ message: { content: '{"ok":true}' } }],
        });
      }
      assert.equal(body.reasoning, undefined);
      assert.ok(fitsContext(body.input));
      const rows = JSON.parse(body.input.split("\n").at(-1));
      received.push(...rows.map((r: { index: number }) => r.index));
      return Response.json({
        output_text: JSON.stringify({
          items: rows.map(({ index }: { index: number }) => ({
            index,
            category: "商务拓展",
          })),
        }),
      });
    },
  );
  await withRuntime(current, () => ask("只返回 JSON"));
  const profile = {
    ...current.responses,
    model: "deepseek-flash",
    key: "test",
    contextLength: 2048,
    reasoningEffort: "auto" as const,
  };
  const original = process.env.RESPONSES_BASE_URL;
  process.env.RESPONSES_BASE_URL = profile.baseUrl = "https://example.org/v1";
  try {
    await withRuntime(
      { ...current, provider: "responses", responses: profile },
      async () => {
        const html = "开头" + "岗位描述示例，欢迎投递。".repeat(1000) + "结尾";
        const sample = pagePrompt("提取岗位：", html, 18000);
        assert.ok(
          sample.startsWith("提取岗位：开头") &&
            sample.endsWith("结尾") &&
            sample.length < html.length &&
            fitsContext(sample),
        );
        const jobs = Array.from({ length: 24 }, (_, i) => ({
          title: "合作专员" + i,
          url: "https://example.org/" + i,
          text: html.slice(0, 400),
        }));
        const values = await enrich("示例", jobs, () => {});
        assert.deepEqual(
          received,
          jobs.map((_, i) => i),
        );
        assert.ok(mock.mock.callCount() > 2);
        assert.ok(values.every((v) => v.二级分类 === "商务拓展"));
      },
    );
  } finally {
    if (original === undefined) delete process.env.RESPONSES_BASE_URL;
    else process.env.RESPONSES_BASE_URL = original;
  }
});
