import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import Excel from "exceljs";
import { workbook } from "../src/export.js";
import { readEntries } from "../src/import.js";
import { fieldsOf } from "../src/fields.js";
import { jobHeaders } from "../src/catalog.js";

const reference = "reference/公司导入模板-2026-12-15.xlsx";
test(
  "公司原表的 100 行与图片保持一一对应，导出后仍可回读",
  { skip: !existsSync(reference) },
  async () => {
    const input = await readEntries(await readFile(reference), reference);
    assert.equal(input.length, 100);
    const output = await readEntries(
      await workbook(
        "company",
        input.map((e) => ({ ...e, issues: [] })),
      ),
      "result.xlsx",
    );
    assert.equal(output.length, input.length);
    input.forEach((e, i) => {
      assert.ok(e.logo?.length);
      assert.deepEqual(output[i].fields, e.fields);
      assert.ok(output[i].logo?.equals(e.logo!));
    });
  },
);
test("重复名单合并入口，拒绝错误日期与跨分类路径；导出正文和日期为文本", async () => {
  assert.equal(
    (
      await readEntries(
        "企业名称,招聘入口\nA,https://example.org\nA,https://example.com",
      )
    )[0].sources.length,
    2,
  );
  assert.throws(() =>
    fieldsOf({ 一级分类: "汽车", 二级分类: "软件研发" }, "job", true),
  );
  assert.throws(() => fieldsOf({ 发布时间: "2026-02-29" }, "job", true));
  const text = "=SUM(A1:A2)\n正文".repeat(250);
  const file = await workbook("job", [
    { fields: { 岗位职责: text, 发布时间: "2026-01-02" }, issues: ["学历"] },
  ]);
  const w = await new Excel.Workbook().xlsx.load(
    file as unknown as Excel.Buffer,
  );
  const s = w.worksheets[0];
  assert.deepEqual((s.getRow(1).values as string[]).slice(1), jobHeaders);
  assert.equal(s.getCell("I2").value, text);
  assert.equal(s.getCell("M2").value, "2026-01-02");
});
