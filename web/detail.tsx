import { useContext, useState } from "react";
import { Play, Save } from "lucide-react";
import type { Company, Job } from "../src/api-types";
import type { Fields } from "../src/contracts";
import { api, Workspace, useData, type Route } from "./api";
import { Dialog, ErrorMessage, Loading, SourceLink, stamp } from "./ui";

export function Detail({ route, close }: { route: Route; close: () => void }) {
  const path = "/" + route.section + "/" + route.id;
  const { data, error } = useData<Job | Company>(path);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const leave = () => {
    if (!busy && (!dirty || window.confirm("修改尚未保存，确定放弃？"))) close();
  };
  return (
    <Dialog
      mode="drawer"
      title={(route.section === "jobs" ? "岗位" : "企业") + "详情 #" + route.id}
      onClose={leave}
    >
      {data ? (
        <Editor
          item={data}
          path={path}
          close={close}
          busy={busy}
          setBusy={setBusy}
          setDirty={setDirty}
          leave={leave}
        />
      ) : error ? (
        <ErrorMessage message={error} />
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}

function Editor({
  item,
  path,
  busy,
  setBusy,
  setDirty,
  leave,
  close,
}: {
  item: Job | Company;
  path: string;
  busy: boolean;
  setBusy: (b: boolean) => void;
  setDirty: (b: boolean) => void;
  leave: () => void;
  close: () => void;
}) {
  const { catalog, notify, start } = useContext(Workspace);
  const company = "companyId" in item ? undefined : item;
  const [fields, setFields] = useState(item.fields);
  const [sources, setSources] = useState(company?.sources.join("\n"));
  const [enabled, setEnabled] = useState(company?.enabled);
  const [logo, setLogo] = useState<File>();
  const [error, setError] = useState("");
  const headers = company ? catalog.companyHeaders : catalog.jobHeaders;
  const changes: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== (item.fields[key] || "")) changes[key] = value;
  }
  const changed = !!(
    Object.keys(changes).length ||
    logo ||
    (company && (enabled !== company.enabled || sources !== company.sources.join("\n")))
  );
  async function save() {
    setBusy(true);
    setError("");
    let patched = false;
    try {
      const updates: { fields: Fields; sources?: string[]; enabled?: boolean } = { fields: changes };
      if (company && sources !== company.sources.join("\n"))
        updates.sources = sources
          ?.split("\n")
          .map((url) => url.trim())
          .filter(Boolean);
      if (enabled !== company?.enabled) updates.enabled = enabled;
      if (Object.keys(changes).length || updates.sources || updates.enabled !== undefined) {
        await api(path, updates, "PATCH");
        patched = true;
      }
      if (logo) {
        const body = new FormData();
        body.set("file", logo);
        await api(path + "/logo", body);
      }
      close();
      notify("修改已保存");
    } catch (e) {
      setError((patched ? "文字信息已保存，图片上传失败。" : "") + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="edit">
        {"companyId" in item ? (
          <div className="row">
            <a className="link" href={"#companies/" + item.companyId}>
              {item.fields.公司}
            </a>
            <span>
              {item.active ? "在聘" : "已下架"} · 首次发现于 {stamp(item.firstSeen)}
            </span>
          </div>
        ) : (
          <div className="row">
            <a className="link" href={"#jobs?companyId=" + item.id + "&active=1"}>
              在聘 {item.jobCount} 个岗位
            </a>
            <button
              disabled={busy || changed}
              onClick={() => start({ companyId: item.id }, "重新采集「" + item.name + "」的招聘信息？")}
            >
              <Play />
              重新采集
            </button>
          </div>
        )}
        {!!item.issues.length && <div className="notice">待复核 · {item.issues.join("、")}</div>}
        {company ? (
          <>
            <fieldset disabled={busy} onChange={() => setDirty(true)}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
                加入每日及全量采集
              </label>
              <label>
                招聘入口（每行一个网址）
                <textarea
                  rows={3}
                  value={sources}
                  placeholder="https://…"
                  onChange={(e) => setSources(e.target.value)}
                />
              </label>
              <label>
                企业图片
                <div className="actions">
                  {company.hasLogo && (
                    <img
                      src={"/api" + path + "/logo?t=" + encodeURIComponent(company.updatedAt)}
                      width="54"
                      height="54"
                      alt="企业图片"
                    />
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => setLogo(e.target.files?.[0])}
                  />
                </div>
              </label>
            </fieldset>
            {!!company.evidence.length && (
              <details>
                <summary>调研依据</summary>
                {company.evidence.map((s, i) => (
                  <p key={i}>
                    <SourceLink url={s} />
                  </p>
                ))}
              </details>
            )}
          </>
        ) : (
          "companyId" in item && (
            <>
              <details>
                <summary>查看原始岗位信息</summary>
                <SourceLink url={item.source} />
                <pre>{item.raw}</pre>
              </details>
              <small>手动修改的岗位字段将在后续采集中保留。</small>
            </>
          )
        )}
        <fieldset className="fields" disabled={busy} onChange={() => setDirty(true)}>
          {headers
            .filter((k) => k !== "图片" && k !== "公司")
            .map((k) => (
              <Field key={k} name={k} fields={fields} update={(v) => setFields({ ...fields, ...v })} />
            ))}
        </fieldset>
      </section>
      <footer>
        <ErrorMessage message={error} />
        <button disabled={busy} onClick={leave}>
          关闭
        </button>
        <button className="primary" disabled={!changed || busy} onClick={save}>
          <Save />
          {busy ? "保存中…" : "保存修改"}
        </button>
      </footer>
    </>
  );
}

function Field({ name, fields, update }: { name: string; fields: Fields; update: (v: Fields) => void }) {
  const {
    catalog: { enums, categories },
  } = useContext(Workspace);
  const choices =
    name === "一级分类"
      ? Object.keys(categories)
      : name === "二级分类"
        ? categories[fields.一级分类] || []
        : enums[name];
  const value = fields[name] || "";
  const change = (v: string) =>
    update(name === "一级分类" ? { 一级分类: v, 二级分类: "" } : { [name]: v });
  if (name === "标签") {
    const values = value.split("，").filter(Boolean);
    return (
      <div className="wide">
        标签
        <div className="tags">
          {choices.map((t) => (
            <label key={t} className="check">
              <input
                type="checkbox"
                checked={values.includes(t)}
                onChange={(e) =>
                  change((e.target.checked ? [...values, t] : values.filter((a) => a !== t)).join("，"))
                }
              />
              {t}
            </label>
          ))}
        </div>
      </div>
    );
  }
  const long = ["公司简介", "岗位职责", "任职要求"].includes(name);
  const link = ["申请链接", "校招官网", "社招官网", "信息来源链接"].includes(name);
  const wide = long || link || ["详细地址", "公司全称", "岗位名称"].includes(name);
  return (
    <label className={wide ? "wide" : ""}>
      {name}
      {link && value && <SourceLink url={value}>打开</SourceLink>}
      {choices ? (
        <select value={value} disabled={!choices.length} onChange={(e) => change(e.target.value)}>
          <option value="">{choices.length ? "未填写" : "请先选择一级分类"}</option>
          {choices.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      ) : long ? (
        <textarea value={value} rows={6} onChange={(e) => change(e.target.value)} />
      ) : (
        <input
          type={name.endsWith("时间") ? "date" : link ? "url" : "text"}
          placeholder={name === "地点" ? "省/市/区" : link ? "https://…" : ""}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </label>
  );
}
