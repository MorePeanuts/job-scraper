import Excel from "exceljs";
import sharp from "sharp";
import { createReadStream, createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Invalid } from "./fields.js";

// Match the example workbook: use a clearly flagged unofficial monogram if no verified image exists.
async function monogram(fields: Fields) {
  const name = Array.from(
    (fields.名称 || fields.公司全称 || "").replace(/[^\p{L}\p{N}]/gu, ""),
  )
    .slice(0, 2)
    .join("");
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="96" fill="#156758"/><text text-anchor="middle" font-family="Noto Sans CJK SC,sans-serif" font-size="168" fill="white" x="256" y="316">' +
    name +
    "</text></svg>";
  return sharp(Buffer.from(svg)).png().toBuffer();
}
import {
  categories,
  companyHeaders,
  jobHeaders,
  enums,
  notes,
} from "./catalog.js";
import type { Fields } from "./contracts.js";

type RecordRow = {
  fields: Fields;
  logo?: Buffer;
  issues: string[];
  evidence?: string[];
};
export async function workbook(
  kind: "job" | "company" | "template",
  data: RecordRow[] = [],
) {
  const w = new Excel.Workbook();
  await populate(w, kind, data);
  return Buffer.from(await w.xlsx.writeBuffer());
}

// ExcelJS streams cell values without retaining every long job description.
// Finish the ZIP before replying, so database errors still reach the admin as JSON.
export async function jobDownload(data: AsyncIterable<RecordRow>) {
  const filename = join(tmpdir(), "zhicai-" + randomUUID() + ".xlsx");
  const stream = createWriteStream(filename, { mode: 0o600 });
  const w = new Excel.stream.xlsx.WorkbookWriter({ stream, useStyles: true });
  const discard = () => unlink(filename).catch(() => {});
  try {
    await populate(w, "job", data, true);
    await w.commit();
    return createReadStream(filename).once("close", discard);
  } catch (e) {
    stream.destroy();
    await discard();
    throw e;
  }
}

async function populate(
  w: Excel.Workbook,
  kind: "job" | "company" | "template",
  data: RecordRow[] | AsyncIterable<RecordRow>,
  streaming = false,
) {
  let count = 0;
  const company = kind === "company";
  const headers = company
    ? companyHeaders
    : kind === "job"
      ? jobHeaders
      : ["企业名称", "招聘入口", "招聘入口2"];
  const sheet = w.addWorksheet(
    company ? "公司导入" : kind === "job" ? "岗位信息" : "企业名单",
    { views: [{ state: "frozen", xSplit: company ? 3 : 2, ySplit: 1 }] },
  );
  const label = (s: Excel.Worksheet, columns: string[]) => {
    const head = s.addRow(columns);
    head.height = 26;
    head.eachCell((c) => {
      c.font = { bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF145F60" },
      };
      c.alignment = { vertical: "middle", horizontal: "center" };
      s.getColumn(c.col).width = 22;
    });
  };
  label(sheet, headers);
  headers.forEach((k, i) => {
    sheet.getColumn(i + 1).width = /职责|要求|简介|入口/.test(k)
      ? 60
      : /链接|官网|地址|全称|公司$|岗位名称/.test(k)
        ? 38
        : k === "图片"
          ? 16
          : 20;
  });
  if (kind !== "template") {
    const options: Record<string, string[]> = company
      ? {
          公司类型: enums.类型,
          行业: enums.行业,
          公司规模: enums.规模,
          标签可选项: enums.标签,
        }
      : {
          工作类型: enums.工作类型,
          一级分类: Object.keys(categories),
          二级分类: Object.values(categories).flat(),
          学历: enums.学历,
        };
    const enumsPage = w.addWorksheet("枚举值");
    label(enumsPage, Object.keys(options));
    const choices = Object.values(options);
    for (let i = 0; i < Math.max(...choices.map((v) => v.length)); i++)
      enumsPage.addRow(choices.map((v) => v[i]));
    const description = w.addWorksheet("填写说明");
    label(description, ["字段", "填写要求"]);
    description.getColumn(2).width = 110;
    for (const note of notes[kind]) description.addRow(note);
    description.addRow([
      "待复核",
      "黄色单元格表示信息待补充或核验，未公布的发布时间不补填。",
    ]);
    for await (const entry of data) {
      if (++count >= 1048576)
        throw new Invalid("已超出 Excel 行数限制，请按企业或批次筛选导出");
      const row = sheet.addRow(
        headers.map((k) => (entry.fields[k] ?? "").slice(0, 32767)),
      );
      row.height = company
        ? 82
        : Math.min(
            400,
            Math.max(
              60,
              ...Object.values(entry.fields).map(
                (v) =>
                  v
                    .split("\n")
                    .reduce(
                      (n, x) => n + Math.max(1, Math.ceil(x.length / 30)),
                      0,
                    ) * 17,
              ),
            ),
          );
      row.eachCell({ includeEmpty: true }, (cell, i) => {
        cell.alignment = { vertical: "middle", wrapText: true };
        cell.numFmt = "@";
        const k = headers[i - 1];
        if (
          entry.issues.some(
            (e) =>
              e.startsWith(k) ||
              (e === "岗位正文" && ["岗位职责", "任职要求"].includes(k)),
          ) ||
          entry.fields[k]?.length > 32767
        ) {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFFEDBB" },
          };
        }
      });
      if (streaming) row.commit();
      if (company) {
        if (!entry.logo) row.getCell(1).note = "非官方简称头像，请核验后替换";
        const logo = entry.logo ?? (await monogram(entry.fields));
        const imageId = w.addImage({
          buffer: logo as unknown as Excel.Buffer,
          extension: "png",
        });
        sheet.addImage(imageId, {
          tl: { col: 0.08, row: row.number - 1 + 0.04 },
          ext: { width: 96, height: 96 },
          editAs: "oneCell",
        });
      }
      if (company) {
        const notes = [...(entry.evidence ?? [])];
        if (!entry.logo) notes.push("图样来源：非官方简称头像");
        if (notes.length)
          row.getCell(13).note = notes.join("\n").slice(0, 3000);
      }
    }
    const cols = company ? ["类型", "行业", "规模"] : Object.keys(options);
    cols.forEach((key, i) => {
      const col = sheet.getColumn(headers.indexOf(key) + 1).letter;
      const c = "ABCD"[i];
      // ExcelJS serialises a range as a single validation entry.
      (
        sheet as Excel.Worksheet & {
          dataValidations: {
            add: (ref: string, spec: Excel.DataValidation) => void;
          };
        }
      ).dataValidations.add(col + "2:" + col + Math.max(1001, count + 1), {
        type: "list",
        allowBlank: true,
        showErrorMessage: true,
        formulae: [
          "'枚举值'!$" + c + "$2:$" + c + "$" + (choices[i].length + 1),
        ],
      });
    });
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, count + 1), column: headers.length },
    };
  } else {
    w.addWorksheet("填写说明").addRow([
      "填写企业名称即可自动调研，可选填一个或多个公开招聘网址。",
    ]);
  }
}
