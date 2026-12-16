import { deadline } from "../src/crawl/normalize.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generic } from "../src/crawl/html.js";
import { compileProgram } from "../src/crawl/program.js";
import { apiRows } from "../src/crawl/browser.js";
import { paged } from "../src/crawl/platforms.js";
import {
  splitNotice,
  postingKeys,
  blockedPosting,
} from "../src/crawl/announcements.js";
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

test("表格门户支持带路径的 href 选择器，逐条读取详情并确认页尾", async () => {
  const html =
    '<table><tr><th>岗位名称</th></tr><tr><td><a href="/zpdetail/42">区域运营经理</a></td></tr></table>共1条记录';
  const result = await generic(input, async (url) => ({
    url,
    html:
      url === input.url
        ? html
        : "<main>工作职责：独立负责项目运营工作，制定区域年度业务计划。</main>",
  }));
  assert.equal(result.jobs[0].title, "区域运营经理");
  assert.ok(result.complete);
});

test("从招聘导航进入同站目录，拒绝使用跨域跳转和投递链接", async () => {
  const seen: string[] = [];
  const result = await generic(input, async (url) => {
    seen.push(url);
    return {
      url,
      html:
        url === input.url
          ? '<a href="https://example.net">岗位介绍</a><a href="/apply">全部职位</a><a href="/list">招聘信息</a>'
          : url.endsWith("/list")
            ? '<a class="job-title" href="/item">软件工程师</a>'
            : "<main>岗位职责：负责平台业务系统研发与稳定性保障和日常维护。</main>",
    };
  });
  assert.deepEqual(seen, [
    input.url,
    "https://example.org/list",
    "https://example.org/item",
  ]);
  assert.equal(result.jobs.length, 1);
});

test("单岗相关推荐和未拆分的公告标题不能通过岗位验证", async () => {
  for (const html of [
    '<a href="/job/333.html">其他公司实习生</a><a href="/job/444.html">其他公司工程师</a>',
    '<script type="application/ld+json">{"@type":"JobPosting","title":"某公司2026年校园招聘","description":"招聘说明"}</script>',
  ]) {
    let calls = 0;
    await assert.rejects(
      generic(
        { ...input, url: "https://example.org/job/112.html" },
        async (url) => {
          calls++;
          return { url, html };
        },
      ),
      /未识别有效岗位|栏目标题/,
    );
    assert.equal(calls, 1);
  }
});

test("保留导航栏翻页，识别数字页码，并校验跨页累计数量", async () => {
  const read = async (url: string) => {
    const n = Number(new URL(url).searchParams.get("page") || 1);
    return {
      url,
      html: url.includes("/item")
        ? "<main>岗位职责：负责企业管理系统的技术方案设计、研发与维护。</main>"
        : '<a class="job-title" href="/item' +
          n +
          '">开发工程师' +
          n +
          "</a>" +
          (n === 1
            ? '共 4 个在招校招岗位<nav><a disabled class="next">首页</a><a class="next" href="?page=1">上一页</a><a class="next" href="?page=2">下一页</a></nav>'
            : n === 2
              ? '<a class="page-btn" href="?page=3">3</a>'
              : ""),
    };
  };
  const result = await generic(input, read);
  assert.equal(result.jobs.length, 3);
  assert.equal(result.complete, false);
  assert.match(result.warning!, /3\/4/);
});

test("企业简介里的统计日期不能使新岗位提前下架", () => {
  const job = {
    title: "司机",
    url: input.url,
    text: "截至2025年12月31日，公司有500人。",
  };
  assert.equal(deadline(job), "");
  assert.equal(
    deadline({
      ...job,
      text: job.text + "报名截止日期\n截至2026年12月30日24时",
    }),
    "2026-12-30",
  );
  assert.equal(
    deadline({ ...job, fields: { 截止时间: "2027-01-04" } }),
    "2027-01-04",
  );
});

test("同站公告跨栏目去重，保留不同子岗位和不同单位的同名岗位", () => {
  const a = {
    title: "司机",
    url: input.url,
    text: "招聘简章\n一、浙江分公司" + "岗位要求".repeat(100),
  };
  const b = {
    ...a,
    url: input.url + "/mirror",
    text: a.text.replace("一、", "重要通知\n一、"),
  };
  assert.equal(postingKeys(a)[1], postingKeys(b)[1]);
  assert.notEqual(postingKeys(a)[1], postingKeys({ ...b, title: "助理" })[1]);
  assert.notEqual(
    postingKeys(a)[1],
    postingKeys({ ...b, text: b.text.replace("浙江", "广东") })[1],
  );
  assert.equal(
    blockedPosting({ ...a, text: "登录查看岗位描述和官网网申入口" }),
    "详情需要登录",
  );
});
