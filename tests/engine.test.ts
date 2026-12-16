import { test } from "node:test";
import assert from "node:assert/strict";
import { runSpider, type Reader } from "../src/engine/sandbox.js";
import { develop, type Attempt } from "../src/engine/develop.js";
const input = {
  url: "https://example.org/jobs",
  company: "测试企业",
  log: () => {},
};
const code = `function* crawl(start){
 let u=start,jobs=[];
 while(u){
  const p=yield* page(u);
  for(const n of p.all('li')){
   const url=n.link('a'),d=yield* page(url);
   jobs.push({title:n.text('a'),url,text:d.body('main'),fields:{地点:'北京市'}})
  }
  u=p.link('.next')
 }
 return {jobs,complete:true}
}`;
const read: Reader = async (url) => {
  const i = url === input.url ? 1 : url.endsWith("?p=2") ? 2 : 0;
  return {
    url,
    html: i
      ? `共2条记录<li><a href="/job/${i}">岗位${i}</a></li>${i === 1 ? '<a class="next" href="?p=2">下一页</a>' : ""}`
      : "<main>负责数据管理、运营平台开发及测试工作。</main>",
  };
};
test("AI 调研、独立编程、失败反馈与重放发布，改版后替换并离线复用", async () => {
  const attempts: Attempt[] = [];
  const record = async (a: Attempt) => attempts.push(a);
  const prompts: string[] = [];
  const save = await develop(
    {
      ...input,
      ask: async (p) => {
        prompts.push(p);
        if (prompts.length === 1)
          return { action: "inspect", kind: "html", url: "/job/1" };
        return {
          action: "write",
          code: prompts.length === 2 ? code.replace("'li'", "'tr'") : code,
        };
      },
    },
    0,
    record,
    "新站",
    read,
  );
  assert.equal(save.jobs.length, 2);
  assert.equal(save.rule.version, 2);
  assert.deepEqual(
    attempts.map((a) => a.passed),
    [false, true],
  );
  assert.match(prompts[2], /没有提取到岗位/);
  const changed: Reader = async (url, kind) => {
    const s = await read(url, kind);
    return { ...s, html: s.html?.replaceAll("li>", "article>") };
  };
  const fix = await develop(
    {
      ...input,
      rule: save.rule,
      ask: async (p) => {
        assert.ok(p.includes(code));
        return { action: "write", code: code.replace("'li'", "'article'") };
      },
    },
    2,
    record,
    "页面改版",
    changed,
  );
  assert.equal(fix.rule.version, 3);
  const offline = await runSpider(input, String(fix.rule.code), changed);
  assert.deepEqual(offline.jobs, save.jobs);
});
test("动态 JSON 分页可由项目脚本控制，遗漏目录时不能发布", async () => {
  const src = `function* crawl(start){yield* page(start);let jobs=[];for(let i=1;i<=2;i++){
 const r=yield* json('/api/jobs?p='+i);
 jobs.push({title:r.name,id:i,url:start,text:r.description})
 }return {jobs,complete:true}}`;
  const reader: Reader = async (url, k) =>
    k === "json"
      ? {
          url,
          json: {
            name: "工程师" + url.at(-1),
            description: "负责设计和交付企业的核心信息系统",
          },
        }
      : { url, html: "共3个职位" };
  const result = await runSpider(input, src, reader);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.complete, false);
  assert.match(result.warning!, /2\/3/);
});
test("隔离文件、环境变量和跨站请求，阻止编造岗位、重复翻页和无限循环", async () => {
  for (const body of [
    "return process.env",
    'return require("fs")',
    'yield* page("https://other.example/")',
    "yield* page(start);yield* page(start)",
    'yield* page(start);return {jobs:[{title:"虚构职位",text:"负责数据管理、运营平台开发及测试工作。",url:start}],complete:true}',
    "while(true){}",
  ]) {
    let calls = 0;
    await assert.rejects(
      runSpider(
        input,
        "function* crawl(start){" + body + "}",
        async (url, k) => {
          calls++;
          return read(url, k);
        },
      ),
    );
    assert.ok(calls <= 1);
  }
});

test("标题含明确失效标记或正文仅有城市和日期时不计为在聘", async () => {
  const { isOpen, summaryOnly } = await import("../src/fields.js");
  assert.equal(isOpen({ 岗位名称: "产品经理（已失效）" }), false);
  const fields = {
    岗位名称: "产品技术岗",
    岗位职责: "产品技术岗\n北京校招12-2 发布",
  };
  assert.ok(summaryOnly(fields));
  assert.ok(
    summaryOnly({
      岗位名称: "产品技术岗",
      岗位职责: "产品技术岗 · 武汉市、深圳市",
    }),
  );
  assert.equal(isOpen(fields), false);
  assert.ok(isOpen({ ...fields, 任职要求: "能独立设计业务流程与产品原型。" }));
});

test("已发布脚本日常运行保留原版本，出现改版时只有维护任务能生成替代版本", async () => {
  const { collect } = await import("../src/engine/index.js");
  const record = async (a: Attempt) => {
    assert.ok(a.passed);
    return 31;
  };
  const spider = { ...input, rule: { kind: "spider", code, version: 12 } };
  const current = await collect(
    spider,
    2,
    async () => assert.fail("不应产生候选版本"),
    read,
  );
  assert.equal(current.rule.version, 12);
  const drift: Reader = async (url, kind) => {
    const src = await read(url, kind);
    return { ...src, html: src.html?.replaceAll("li>", "article>") };
  };
  await assert.rejects(
    collect(spider, 2, async () => assert.fail("无模型时禁止修改代码"), drift),
    /没有提取到/,
  );
  const repaired = await collect(
    {
      ...spider,
      ask: async (prompt) => {
        assert.ok(prompt.includes(code));
        return { action: "write", code: code.replace("'li'", "'article'") };
      },
    },
    2,
    record,
    drift,
  );
  assert.equal(repaired.rule.version, 31);
  assert.deepEqual(current.jobs, repaired.jobs);
});

test("公告标题截止日只采用带有近期发布依据的月份和日期", async () => {
  const { deadline } = await import("../src/crawl/normalize.js");
  const j = {
    title: "软件工程师",
    url: "https://example.org/post/2026/11/09/a",
    text: "2027 校招｜11.13 网申截止！",
  };
  assert.equal(deadline(j), "2026-11-13");
  assert.equal(deadline({ ...j, url: input.url }), "");
  assert.equal(
    deadline({ ...j, text: "2027 校招｜1.8 报名截止" }),
    "2027-01-08",
  );
  assert.equal(deadline({ ...j, text: "2027 校招｜7.8 报名截止" }), "");
});

test("脚本可捕捉分页失败并返回已有记录，无法自行声明完整", async () => {
  const src = `function* crawl(start){const p=yield* page(start);try{yield* json('/api/list?page=2')}catch{}
 return {jobs:[{title:p.text('h1'),url:start,text:p.body('main')}],complete:true}}`;
  const r = await runSpider(input, src, async (url, kind) => {
    if (kind === "json") throw Error("HTTP 503");
    return {
      url,
      html: "<h1>软件开发</h1><main>配合团队完成数据处理程序开发和维护。</main>",
    };
  });
  assert.equal(r.jobs.length, 1);
  assert.equal(r.complete, false);
  assert.match(r.warning!, /503/);
});

test("跨栏目比较完整公告与单岗节选，区分城市、企业站点和发布时间", async () => {
  const { mirrorKey, sameExcerpt } =
    await import("../src/crawl/announcements.js");
  const full = {
    url: input.url,
    title: "销售经理岗位",
    text: "招聘简章" + "负责日常市场开发与售后服务。".repeat(20),
    fields: { 发布时间: "2026-10-21" },
  };
  const part = {
    ...full,
    url: input.url + "/2",
    title: "销售经理",
    text: full.text.slice(20, 155),
  };
  assert.equal(mirrorKey(full, "武汉"), mirrorKey(part, "武汉"));
  assert.ok(sameExcerpt(full, part));
  assert.notEqual(mirrorKey(full, "北京"), mirrorKey(part, "武汉"));
  assert.notEqual(
    mirrorKey(full, "武汉"),
    mirrorKey({ ...part, url: "https://example.net" }, "武汉"),
  );
  assert.ok(
    !sameExcerpt(full, { ...part, fields: { 发布时间: "2026-12-21" } }),
  );
});

test("常规网页检查复用开发时下载的网页，避免对同一入口重复发请求", async () => {
  const { collect } = await import("../src/engine/index.js");
  const seen: string[] = [];
  const run = await collect(
    {
      ...input,
      ask: async () => ({ action: "stop", reason: "没有可识别列表" }),
    },
    0,
    async () => assert.fail(),
    async (url) => {
      seen.push(url);
      return {
        url,
        html:
          url === input.url
            ? '<a class="job-title" href="/detail/1">开发工程师</a>'
            : "<main>独立开发后台数据管理和分析平台，负责质量控制和运行维护。</main>",
      };
    },
  );
  assert.equal(run.jobs.length, 1);
  assert.deepEqual(seen, [input.url, "https://example.org/detail/1"]);
});
