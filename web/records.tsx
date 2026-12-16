import { useContext, useState } from "react";
import { ChevronRight, Download, FileSpreadsheet, Upload, X } from "lucide-react";
import type { Company, Job, Page } from "../src/api-types";
import { Workspace, type Route, useData, size } from "./api";
import { Dialog, Empty, ErrorMessage, Loading, Pagination, SearchBox, stamp } from "./ui";
import { State } from "./tasks";
import { Detail } from "./detail";

function Export({ route, count, close }: { route: Route; count: number; close: () => void }) {
  const [strict, setStrict] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const name = route.section === "jobs" ? "岗位信息汇总" : "公司导入模板";
  async function download() {
    const params = new URLSearchParams(route.params);
    params.delete("page");
    if (strict) params.set("strict", "1");
    setBusy(true);
    try {
      const response = await fetch("/api/export/" + route.section + ".xlsx?" + params);
      if (!response.ok) throw Error((await response.json().catch(() => ({}))).message || "导出失败");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name + "-" + stamp(new Date().toISOString()).slice(0, 10) + ".xlsx";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="导出 Excel" mode="confirm" onClose={() => !busy && close()}>
      <section>
        <h3>
          <FileSpreadsheet />
          {name}.xlsx
        </h3>
        <p>包含当前筛选条件下的全部 {count.toLocaleString()} 条记录，跨页导出。</p>
        <label className="check">
          <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
          排除待复核记录
        </label>
        <ErrorMessage message={error} />
      </section>
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary" onClick={download} disabled={busy}>
          <Download />
          {busy ? "正在生成…" : "下载表格"}
        </button>
      </footer>
    </Dialog>
  );
}

function Filters({ route, jobs }: { route: Route; jobs: boolean }) {
  const { catalog } = useContext(Workspace);
  const { params, update } = route;
  const filters = Array.from(params.keys()).filter((key) => key !== "page");
  function select(name: string, key: string, values: string[]) {
    return (
      <select
        aria-label={name}
        value={params.get(key) || ""}
        onChange={(e) => update({ [key]: e.target.value })}
      >
        <option value="">{name}</option>
        {values.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    );
  }
  return (
    <div className="filters">
      <SearchBox route={route} title={jobs ? "搜索岗位或企业" : "搜索企业"} />
      {jobs && (
        <>
          <select
            aria-label="在聘状态"
            value={params.get("active") || ""}
            onChange={(e) => update({ active: e.target.value })}
          >
            <option value="">全部状态</option>
            <option value="1">在聘</option>
            <option value="0">已下架</option>
            <option value="lead">仅列表摘要</option>
          </select>
          {select("工作类型", "type", catalog.enums.工作类型)}
          {select("一级分类", "category", Object.keys(catalog.categories))}
          <label className="date">
            新增自
            <input
              aria-label="首次发现起始日期"
              type="date"
              value={params.get("since") || ""}
              onChange={(e) => update({ since: e.target.value })}
            />
          </label>
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={params.get("review") === "1"}
          onChange={(e) => update({ review: e.target.checked ? "1" : "" })}
        />
        仅待复核
      </label>
      {["batchId", "companyId"].map(
        (key) =>
          params.has(key) && (
            <button key={key} onClick={() => update({ [key]: "" })}>
              {key === "batchId" ? "任务" : "企业"} #{params.get(key)}
              <X />
            </button>
          ),
      )}
      {!!filters.length && (
        <a className="link" href={"#" + route.section}>
          重置筛选
        </a>
      )}
    </div>
  );
}

function RecordRow({ item, href }: { item: Company | Job; href: string }) {
  const f = item.fields;
  const review =
    item.issues.length > 0 ? (
      <span className="pill amber" title={item.issues.join("、")}>
        待复核
      </span>
    ) : (
      <span className="pill green">齐全</span>
    );
  return "companyId" in item ? (
    <tr>
      <td>
        <a className="name clip" href={href} title={f.岗位名称}>
          {f.岗位名称}
        </a>
        <small className="clip" title={f.公司}>
          {f.公司}
        </small>
      </td>
      <td data-label="类型 / 学历">
        {f.工作类型 || "—"}
        <small>{f.学历}</small>
      </td>
      <td data-label="岗位分类">
        {f.二级分类 || "—"}
        <small>{f.一级分类}</small>
      </td>
      <td className="wrap" data-label="地点">
        {f.地点 || "—"}
      </td>
      <td>{item.active ? "在聘" : item.issues.includes("仅列表摘要") ? "仅列表摘要" : "已下架"}</td>
      <td>{review}</td>
      <td data-label="最近发现">{stamp(item.lastSeen)}</td>
      <td>
        <a className="link" href={href}>
          详情
          <ChevronRight />
        </a>
      </td>
    </tr>
  ) : (
    <tr>
      <td>
        <a className="company" href={href}>
          <Logo company={item} />
          <div>
            <b className="clip" title={item.name}>
              {item.name}
            </b>
            <small className="clip">{f.行业 || "行业待补充"}</small>
          </div>
        </a>
      </td>
      <td className="wrap" data-label="地点">
        {f.地点 || "—"}
      </td>
      <td data-label="在聘岗位">
        <a className="link" href={"#jobs?active=1&companyId=" + item.id}>
          {item.jobCount}
        </a>
      </td>
      <td>
        <State value={item.status} />
        {!item.enabled && <small>已停用</small>}
      </td>
      <td>{review}</td>
      <td data-label="更新时间">{stamp(item.updatedAt)}</td>
      <td>
        <a className="link" href={href}>
          详情
          <ChevronRight />
        </a>
      </td>
    </tr>
  );
}

function Logo({ company }: { company: Company }) {
  return company.hasLogo ? (
    <img
      alt=""
      width="34"
      height="34"
      loading="lazy"
      src={"/api/companies/" + company.id + "/logo?t=" + encodeURIComponent(company.updatedAt)}
    />
  ) : (
    <span className="avatar">{company.name.slice(0, 1)}</span>
  );
}

export function Records({ route }: { route: Route }) {
  const { overview, openImport } = useContext(Workspace);
  const [showExport, setExport] = useState(false);
  const jobs = route.section === "jobs";
  const { data, error } = useData<Page<Job | Company>>(
    "/" + route.section + "?size=" + size + "&" + route.params,
    route.id ? 0 : 20000,
  );
  const columns = jobs
    ? ["岗位 / 企业", "类型 / 学历", "岗位分类", "工作地点", "状态", "资料", "最近发现", "操作"]
    : ["企业 / 行业", "所在地", "在聘岗位", "采集状态", "资料", "更新时间", "操作"];
  const query = route.params.size ? "?" + route.params : "";
  const url = "#" + route.section;
  const label = jobs ? "岗位" : "企业";
  return (
    <>
      <div className="heading">
        <h1>{label}库</h1>
        <div className="actions">
          <button disabled={!data?.total} onClick={() => setExport(true)}>
            <Download />
            导出 Excel
          </button>
          {!jobs && (
            <button className="primary" onClick={openImport}>
              <Upload />
              导入企业
            </button>
          )}
        </div>
      </div>
      <section className="panel">
        <Filters route={route} jobs={jobs} />
        <ErrorMessage message={error || ""} />
        {data ? (
          <>
            {!data.items.length ? (
              <Empty title={route.params.size ? "没有符合筛选条件的" + label : "暂无" + label}>
                {route.params.size ? (
                  <a className="link" href={url}>
                    查看全部{label}
                  </a>
                ) : !overview.companies ? (
                  <button className="primary" onClick={openImport}>
                    导入企业
                  </button>
                ) : (
                  <a className="link" href="#batches">
                    查看采集任务
                  </a>
                )}
              </Empty>
            ) : (
              <div className="scroll">
                <table className={jobs ? "jobs-table" : "companies-table"}>
                  <thead>
                    <tr>
                      {columns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((item) => (
                      <RecordRow key={item.id} item={item} href={url + "/" + item.id + query} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pagination
              page={route.page}
              size={size}
              total={data.total}
              go={(page) => route.update({ page: String(page) })}
            />
          </>
        ) : (
          !error && <Loading />
        )}
      </section>
      {showExport && !!data && (
        <Export route={route} count={data.total} close={() => setExport(false)} />
      )}
      {!!route.id && <Detail route={route} key={route.id} close={() => location.replace(url + query)} />}
    </>
  );
}
