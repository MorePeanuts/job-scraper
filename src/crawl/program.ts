// Parse a small, pure subset of JavaScript. Neither the submitted JS nor its
// strings are ever evaluated by Node or by the page's browser.
import { parse, type Expression } from "acorn";
import type { CheerioAPI } from "cheerio";
import { plainText } from "./platforms.js";

const columns = [
  "title",
  "url",
  "location",
  "body",
  "date",
  "deadline",
  "education",
  "requirements",
  "id",
] as const;
type Column = (typeof columns)[number];
type Row = Partial<Record<Column, string>>;
type Reader = ($: CheerioAPI, node: ReturnType<CheerioAPI>) => string;
function check(ok: unknown, message = "程序超出允许的提取语法"): asserts ok {
  if (!ok) throw new Error(message);
}
export function validSelector(value: string) {
  return (
    value.length <= 160 &&
    !/[^\w .#\->[\]*=~$^'"\u4e00-\u9fa5]/.test(
      value
        .replace(
          /\[(?:href|data-[\w-]+)[*^$]?=(?:"[^"\]\\]*"|'[^'\]\\]*')\]/g,
          "",
        )
        .replace(/:(?:first-child|last-child|nth-child\(\d{1,3}\))/g, ""),
    ) &&
    value.split(" ").length < 20
  );
}
function call(node: Expression, target: string, methods: string[]) {
  check(
    node.type === "CallExpression" &&
      !node.optional &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      !node.callee.optional,
  );
  const { object, property } = node.callee;
  check(
    object.type === "Identifier" &&
      object.name === target &&
      property.type === "Identifier" &&
      methods.includes(property.name),
  );
  const args = node.arguments.map((arg) => {
    check(arg.type === "Literal" && typeof arg.value === "string");
    return arg.value;
  });
  check(validSelector(args[0] ?? ""), "不允许的 CSS 选择器");
  return { method: property.name, args };
}
function reader(
  node: Expression,
  target: string,
  key: Column,
  depth = 0,
): Reader {
  check(depth < 4);
  if (node.type === "LogicalExpression" && node.operator === "||") {
    const a = reader(node.left, target, key, depth + 1),
      b = reader(node.right, target, key, depth + 1);
    return ($, el) => a($, el) || b($, el);
  }
  const { method, args } = call(
    node,
    target,
    key === "url" ? ["attr"] : ["text", "body", "attr"],
  );
  if (method === "attr")
    check(
      args.length === 2 &&
        (key === "url"
          ? args[1] === "href"
          : /^(?:title|datetime|data-[\w-]+)$/.test(args[1])),
    );
  else check(args.length <= 1);
  return (_$, el) => {
    const target = args[0] ? el.find(args[0]).first() : el;
    if (method === "attr") return (target.attr(args[1]) ?? "").trim();
    if (method === "body") return plainText(target.html() ?? "");
    return target.text().replace(/\s+/g, " ").trim();
  };
}
export function compileProgram(code: string) {
  check(code.length > 0 && code.length <= 3000, "代码长度不符合要求");
  const ast = parse(code, { ecmaVersion: 2022 });
  const stmt = ast.body[0];
  check(ast.body.length === 1 && stmt.type === "ExpressionStatement");
  const fn = stmt.expression;
  check(
    fn.type === "ArrowFunctionExpression" &&
      !fn.async &&
      fn.params.length === 1 &&
      fn.params[0].type === "Identifier",
  );
  const expr = fn.body;
  check(
    expr.type === "CallExpression" &&
      !expr.optional &&
      expr.arguments.length === 1 &&
      expr.callee.type === "MemberExpression" &&
      !expr.callee.computed &&
      !expr.callee.optional &&
      expr.callee.property.type === "Identifier" &&
      expr.callee.property.name === "map" &&
      expr.callee.object.type !== "Super",
  );
  const { args } = call(expr.callee.object, fn.params[0].name, ["all"]);
  check(
    args.length === 1 &&
      args[0].trim() &&
      !["*", "html", "body"].includes(args[0].trim()),
    "需要明确的重复项选择器",
  );
  const cb = expr.arguments[0];
  check(
    cb.type === "ArrowFunctionExpression" &&
      !cb.async &&
      cb.params.length === 1 &&
      cb.params[0].type === "Identifier" &&
      cb.body.type === "ObjectExpression",
  );
  const fields = new Map<Column, Reader>();
  for (const prop of cb.body.properties) {
    check(
      prop.type === "Property" &&
        !prop.computed &&
        prop.kind === "init" &&
        prop.key.type === "Identifier",
    );
    const key = prop.key.name as Column;
    check(columns.includes(key) && !fields.has(key));
    fields.set(key, reader(prop.value as Expression, cb.params[0].name, key));
  }
  check(
    fields.has("title") && (fields.has("body") || fields.has("url")),
    "程序需提取标题和正文或详情链接",
  );
  return {
    item: args[0],
    inline: fields.has("body"),
    run($: CheerioAPI, el: ReturnType<CheerioAPI>) {
      const row: Row = {};
      for (const [name, fn] of fields) row[name] = fn($, el);
      return row;
    },
  };
}
