import * as path from "node:path/posix";
import { buffer } from "node:stream/consumers";
import yauzl from "yauzl";
import { load } from "cheerio";
import sharp from "sharp";
import { parse } from "csv-parse/sync";
import { companyHeaders } from "./catalog.js";
import type { Fields } from "./contracts.js";
import { Invalid, fieldsOf, webUrl } from "./fields.js";

export type Entry = {
  name: string;
  fields: Fields;
  sources: string[];
  logo?: Buffer;
};
export async function imagePng(bytes: Buffer) {
  if (bytes.byteLength > 8 * 1024 * 1024) throw new Invalid("图片最大 8 MB");
  const input = sharp(bytes, { limitInputPixels: 16_000_000 });
  const info = await input.metadata();
  if (!["jpeg", "png", "webp", "gif", "ico", "svg"].includes(info.format ?? ""))
    throw new Invalid("图片格式不支持");
  return input
    .resize(512, 512, { fit: "contain", background: "#00000000" })
    .png()
    .toBuffer();
}

// Read OOXML parts directly. Some Office exports prefix all tags with x:, including the workbook itself.
function parts(bytes: Buffer) {
  return new Promise<Map<string, Buffer>>((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const files = new Map<string, Buffer>();
      let n = 0;
      zip
        .on("error", reject)
        .on("end", () => resolve(files))
        .on("entry", (entry: yauzl.Entry) => {
          if (
            (n += entry.uncompressedSize) > 80 * 1024 * 1024 ||
            zip.entryCount > 6000
          ) {
            zip.close();
            return reject(new Invalid("工作簿解压后过大，请分批上传"));
          }
          if (
            !/^xl\/.*(?:\.xml|\.rels|\.(?:png|jpe?g|gif|webp))$/i.test(
              entry.fileName,
            )
          )
            return zip.readEntry();
          zip.openReadStream(entry, (err, stream) => {
            if (err) return reject(err);
            buffer(stream).then((data) => {
              files.set(entry.fileName, data);
              zip.readEntry();
            }, reject);
          });
        });
      zip.readEntry();
    });
  });
}
async function xlsx(bytes: Buffer) {
  const files = await parts(bytes);
  const xml = (name: string) =>
    load((files.get(name)?.toString() ?? "").replace(/(<\/?)[\w]+:/g, "$1"), {
      xml: true,
    });
  function rels(name: string) {
    const rel = xml(
      path.join(path.dirname(name), "_rels", path.basename(name) + ".rels"),
    );
    const entries = new Map<string, string>();
    rel("Relationship").each((_, node) => {
      const { Target, Id } = node.attribs;
      if (Target && Id)
        entries.set(Id, path.resolve("/", path.dirname(name), Target).slice(1));
    });
    return entries;
  }
  const book = "xl/workbook.xml";
  const sheet =
    rels(book).get(xml(book)("sheet").first().attr("r:id") ?? "") ??
    "xl/worksheets/sheet1.xml";
  const $ = xml(sheet),
    shared = xml("xl/sharedStrings.xml");
  const strings = shared("si")
    .toArray()
    .map((n) => shared(n).find("t").text());
  const rows: string[][] = [];
  $("sheetData row").each((i, row) => {
    if (i > 10000) throw new Invalid("请分批导入，每批至多 10000 行");
    const values: string[] = [];
    $(row)
      .children("c")
      .each((j, c) => {
        const { r, t } = c.attribs;
        const col = r ? r.charCodeAt(0) - 65 : j;
        if (col < 0 || col > 25 || (r && !/^[A-Z]\d+$/.test(r))) return;
        const v = $(c).find("v").text();
        values[col] = (
          t === "s"
            ? (strings[Number(v)] ?? "")
            : t === "inlineStr"
              ? $(c).find("t").text()
              : v
        ).trim();
      });
    rows[Number(row.attribs.r || i + 1) - 1] = values;
  });
  const pictures = new Map<number, Buffer>();
  const drawing = rels(sheet).get($("drawing").attr("r:id") ?? "");
  if (drawing) {
    const media = rels(drawing),
      d = xml(drawing);
    d("oneCellAnchor,twoCellAnchor").each((_, node) => {
      const src = media.get(d(node).find("blip").attr("r:embed") ?? "");
      const data = src && files.get(src);
      if (data && d(node).find("from col").text() === "0")
        pictures.set(Number(d(node).find("from row").text()), data);
    });
  }
  return { rows, pictures };
}
export async function readEntries(
  input: Buffer | string,
  filename = "",
): Promise<Entry[]> {
  let rows: string[][],
    pictures = new Map<number, Buffer>();
  try {
    if (Buffer.isBuffer(input) && /\.xlsx$/i.test(filename))
      ({ rows, pictures } = await xlsx(input));
    else {
      const text = input.toString().replace(/^\uFEFF/, "");
      rows = parse(text, {
        delimiter: text.includes("\t")
          ? "\t"
          : text.includes("，") && !text.includes(",")
            ? "，"
            : ",",
        skip_empty_lines: true,
        relax_column_count: true,
        trim: true,
      });
    }
  } catch (e) {
    if (e instanceof Invalid) throw e;
    throw new Invalid("无法读取文件，请使用未加密的 XLSX 或 UTF-8 CSV");
  }
  if (rows.length > 10001) throw new Invalid("请分批导入，每批至多 10000 行");
  const headers = rows[0] ?? [];
  const key = [
    "公司全称",
    "企业全称",
    "公司名称",
    "企业名称",
    "企业",
    "公司",
    "名称",
    "name",
  ].find((k) => headers.includes(k));
  if (headers.includes("岗位名称"))
    throw new Invalid("请上传企业名单，非岗位汇总表");
  const entries = new Map<string, Entry>();
  for (let i = key ? 1 : 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row?.some((x) => x)) continue;
    const name = (
      row[key ? headers.indexOf(key) : 0] ||
      row[headers.indexOf("名称")] ||
      ""
    ).trim();
    if (!name || name.length > 160)
      throw new Invalid("第 " + (i + 1) + " 行企业名称为空或过长");
    const fields: Fields = {},
      sources: string[] = [];
    row.forEach((value, j) => {
      if (!value) return;
      const field = key ? headers[j] : "";
      if (companyHeaders.includes(field) && field !== "图片")
        fields[field] = value;
      if (
        (!key && j > 0) ||
        /^(校招官网|社招官网|招聘.*|url\d*|官网|网址|链接)$/i.test(field)
      ) {
        if (!webUrl(value))
          throw new Invalid(
            "第 " + (i + 1) + " 行招聘入口应以 http:// 或 https:// 开头",
          );
        sources.push(value);
      }
    });
    const prev = entries.get(name),
      picture = pictures.get(i);
    const logo = picture
      ? await imagePng(picture).catch(() => {
          throw new Invalid("第 " + (i + 1) + " 行图片无法读取");
        })
      : prev?.logo;
    entries.set(name, {
      name,
      fields: { ...prev?.fields, ...fieldsOf(fields, "company", true) },
      sources: [...new Set([...(prev?.sources ?? []), ...sources])],
      logo,
    });
  }
  if (!entries.size) throw new Invalid("请至少填写一家企业");
  return [...entries.values()];
}
