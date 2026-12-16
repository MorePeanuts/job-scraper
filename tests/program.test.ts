import { test } from "node:test";
import assert from "node:assert/strict";
import { generic } from "../src/crawl/html.js";
import { compileProgram } from "../src/crawl/program.js";
import { apiRows } from "../src/crawl/browser.js";
import { paged } from "../src/crawl/platforms.js";
import { splitNotice } from "../src/crawl/announcements.js";
const input = {
  company: "示例有限公司",
  url: "https://example.org/jobs",
  log: () => {},
};
test("生成代码经过验证才可复用，改版触发修复，拒绝读取环境和构造链接", async () => {
  const bad = [
    "process.env.KEY",
    'row.constructor("return this")()',
    'row.text("a") + "添加内容"',
    'row.attr("a","onclick")',
    'row.text(":has(:has(a))")',
  ];
  for (const value of bad)
    assert.throws(() =>
      compileProgram(
        `page=>page.all("li").map(row=>({title:${value},body:row.body("")}))`,
      ),
    );
  let cls = "vacancy";
  const read = async (url: string) => ({
    url,
    html: `<ul><li class="${cls}"><b>软件工程师</b><p>负责校园信息平台的后端研发和部署维护，要求熟悉数据库。</p><a href="mailto:test@example.org">邮件投递</a></li></ul>`,
  });
  let calls = 0;
  const ask = async () => ({
    kind: "program",
    code: `page=>page.all(".${++calls === 1 ? "wrong" : cls}").map(row=>({title:row.text("b"),url:row.attr("a","href"),body:row.body("p")}))`,
  });
  const first = await generic({ ...input, ask }, read);
  assert.equal(calls, 2);
  assert.equal(first.jobs[0].url, input.url);
  assert.ok(first.complete);
  assert.deepEqual(
    (await generic({ ...input, rule: first.rule, ask }, read)).jobs,
    first.jobs,
  );
  assert.equal(calls, 2);
  cls = "changed";
  const fixed = await generic({ ...input, rule: first.rule, ask }, read);
  assert.equal(calls, 3);
  assert.notEqual(first.rule.code, fixed.rule.code);
  assert.ok(fixed.complete);
});
test("多岗位简章分开身份和职责，保留原文供截止日期核验", () => {
  const text =
    "社会招聘\n三、招聘岗位简介\n（一）数据开发工程师\n1.岗位职责：建设指标体系。\n2.招聘数量：2人\n（二）产品经理\n1.岗位职责：负责需求管理。\n四、报名方式\n截至2027年1月15日24时";
  const rows = splitNotice({ title: "集团招聘简章", url: input.url, text });
  assert.deepEqual(
    rows.map((x) => x.title),
    ["数据开发工程师", "产品经理"],
  );
  assert.notEqual(rows[0].id, rows[1].id);
  assert.ok(!rows[0].fields!.岗位职责.includes("需求管理"));
  assert.ok(rows.every((j) => j.text === text));
});
test("分页轻微重叠时重读并继续，独立 ID 与总数一致才确认完整", async () => {
  const result = await paged(
    input,
    "测试",
    async (page) => ({
      total: 4,
      rows: [["a", "b"], ["b", "c"], ["d"]][page - 1],
    }),
    async (id) => ({ id, title: "职位" + id, url: input.url, text: "正文" }),
    (id) => id,
  );
  assert.equal(result.complete, true);
  assert.equal(result.jobs.length, 4);
});
test("动态数据仅保留岗位信息，跳过推荐和敏感字段", () => {
  const row = {
    jobName: "测试工程师",
    jobDescription:
      "企业信息系统自动化测试应用开发与维护，任职要求有相关开发经验。",
    token: "secret",
  };
  assert.ok(apiRows({ data: [row] }).includes(row.jobName));
  assert.ok(!apiRows({ data: [row] }).includes("secret"));
  assert.equal(apiRows({ recommended: [row] }), "");
});
