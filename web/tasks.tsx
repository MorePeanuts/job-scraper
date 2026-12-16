import { useContext, useState } from "react";
import { ChevronDown, ChevronRight, RotateCw, Upload } from "lucide-react";
import type { Batch, Page, Status, Task, RuleCheck } from "../src/api-types";
import { Workspace, size, useData, type Route } from "./api";
import { Empty, ErrorMessage, Launch, Loading, Pagination, SearchBox, stamp } from "./ui";

const kinds = { maintenance: "自动维护", daily: "定时采集", manual: "手动采集", import: "企业适配", retry: "重试任务" };
const states = {
  pending: "等待中",
  running: "采集中",
  success: "已完成",
  partial: "部分完成",
  failed: "失败",
};
export function State({ value }: { value: Status }) {
  return <span className={"state " + value}>{states[value]}</span>;
}

function batchState(b: Batch): Status {
  if (b.running) return "running";
  if (b.pending) return "pending";
  if (b.failed === b.total) return "failed";
  return b.failed || b.partial ? "partial" : "success";
}

function Progress({ batch: b }: { batch: Batch }) {
  return (
    <div className="progress">
      <div>
        {(["success", "partial", "failed", "running"] as const).map((k) => (
          <i key={k} className={k} style={{ width: (100 * b[k]) / (b.total || 1) + "%" }} />
        ))}
      </div>
      {b.success + b.partial + b.failed} / {b.total}
    </div>
  );
}

export function BatchTable({ batches }: { batches: Batch[] }) {
  const { openImport } = useContext(Workspace);
  return !batches.length ? (
    <Empty title="还没有采集任务">
      <p>导入企业名单，自动适配招聘入口并采集首批岗位。</p>
      <button className="primary" onClick={openImport}>
        <Upload />
        导入企业
      </button>
    </Empty>
  ) : (
    <div className="scroll">
      <table className="batch-table">
        <thead>
          <tr>
            <th>任务</th>
            <th>创建时间</th>
            <th>状态</th>
            <th>企业进度</th>
            <th>采集岗位</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {batches.map((b) => (
            <tr key={b.id}>
              <td>
                <a className="name" href={"#batches/" + b.id}>
                  {kinds[b.kind]} <small>#{b.id}</small>
                </a>
              </td>
              <td data-label="创建时间">{stamp(b.createdAt)}</td>
              <td>
                <State value={batchState(b)} />
              </td>
              <td data-label="企业进度">
                <Progress batch={b} />
              </td>
              <td data-label="岗位">
                <a className="link" href={"#jobs?batchId=" + b.id}>
                  {b.jobCount.toLocaleString()}
                </a>
              </td>
              <td>
                <a className="link" href={"#batches/" + b.id}>
                  详情
                  <ChevronRight />
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Batches({ route }: { route: Route }) {
  const { data, error } = useData<Page<Batch>>("/batches?page=" + route.page + "&size=" + size, 5000);
  return (
    <>
      <div className="heading">
        <h1>采集任务</h1>
        <Launch />
      </div>
      <ErrorMessage message={error || ""} />
      <section className="panel">
        {data ? (
          <>
            <BatchTable batches={data.items} />
            <Pagination
              page={route.page}
              total={data.total}
              size={size}
              go={(page) => route.update({ page: String(page) })}
            />
          </>
        ) : (
          !error && <Loading />
        )}
      </section>
    </>
  );
}

function RuleHistory({ taskId }: { taskId: number }) {
  const { data, error } = useData<RuleCheck[]>("/tasks/" + taskId + "/rules");
  if (error) return <ErrorMessage message={error} />;
  if (!data) return <Loading />;
  if (!data.length) return <small>没有可验证的解析结果，请查看上方日志。</small>;
  return (
    <div className="rule-history">
      {data.map((r) => {
        const label = r.version ? "独立爬虫 #"+r.version : !r.kind ? "未发布候选" : r.code
          ? r.code === r.previousCode ? "复用 AI 代码" : r.previousCode ? "AI 更新代码" : "AI 生成代码"
          : r.kind === "list" ? "列表规则"
          : r.kind === "article" ? "公告提取"
          : r.kind === "explicit-empty" ? "空目录"
          : r.kind === "json-ld" ? "结构化数据"
          : r.kind;
        return (
          <section key={r.url}>
            <div className="row">
              <strong>{label} · {r.count} 条</strong>
              <span className={"state " + (r.complete ? "success" : "partial")}>
                {r.complete ? r.version && r.activeVersion===r.version ? "正在使用" : "验证通过" : "覆盖未确认"}
              </span>
            </div>
            <a href={r.url} target="_blank" rel="noopener noreferrer">{r.url}</a>
            {r.warning && <small>{r.warning}</small>}
            {r.activeVersion && r.activeVersion !== r.version && <small>当前执行版本 #{r.activeVersion}</small>}
            {r.code && <pre>{r.code}</pre>}
            {!!r.trials?.length && (
              <div className="spider-versions">
                {r.trials.map((v) => (
                  <details key={v.id}>
                    <summary>版本 #{v.id} · {v.published ? "已发布" : v.passed ? "试跑通过，未发布" : "未通过"} · {v.count} 条</summary>
                    <small>{v.report}</small>
                    {v.id !== r.version && <pre>{v.code}</pre>}
                    <a download={"crawler-"+v.id+".js"} href={"data:text/javascript;charset=utf-8,"+encodeURIComponent(v.code.replace(/[\uD800-\uDFFF]/gu,"�"))}>下载源码</a>
                  </details>
                ))}
              </div>
            )}
            {r.detail && <small>详情选择器　{r.detail}</small>}
            {r.next && <small>翻页选择器　{r.next}</small>}
            {r.previousCode && r.previousCode !== r.code && (
              <details>
                <summary>查看上一次验证通过的代码</summary>
                <pre>{r.previousCode}</pre>
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}

function TaskItem({ task: t, batchId }: { task: Task; batchId: number }) {
  const [showRules, setShowRules] = useState(false);
  const [open, toggle] = useState(t.status === "failed" || t.status === "partial");
  const { start } = useContext(Workspace);
  return (
    <div className="task">
      <div className="row">
        <button className="toggle" aria-expanded={open} onClick={() => toggle(!open)}>
          <ChevronDown />
          {t.name}
        </button>
        <State value={t.status} />
        <div className="actions">
          <a className="link" href={"#jobs?batchId=" + batchId + "&companyId=" + t.companyId}>
            {t.jobCount} 个岗位
          </a>
          <a href={"#companies/" + t.companyId}>企业详情</a>
          {["failed", "partial"].includes(t.status) && (
            <button
              className="link"
              onClick={() => start({ companyId: t.companyId, repair: true }, "重新检查「" + t.name + "」并尝试使用 AI 修复异常入口？本次操作可能产生模型费用。")}
            >
              AI 诊断与修复
            </button>
          )}
        </div>
      </div>
      {t.error && <ErrorMessage message={t.error} />}
      {open && (
        <div className="logs">
          <small>最近更新于 {stamp(t.updatedAt)}</small>
          <pre>{t.logs.join("\n") || "暂无执行日志"}</pre>
          {["success", "partial","failed"].includes(t.status) && (
            <details className="rule-checks" open={showRules}
              onToggle={(e) => setShowRules(e.currentTarget.open)}>
              <summary>采集代码与验证结果</summary>
              {showRules && <RuleHistory taskId={t.id} />}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export function BatchDetail({ route }: { route: Route }) {
  const { start } = useContext(Workspace);
  const path = "/batches/" + route.id;
  const { data: b, error } = useData<Batch>(path, 4000);
  const tasks = useData<Page<Task>>(path + "/tasks?size=" + size + "&" + route.params, 4000);
  if (!b) return error ? <ErrorMessage message={error} /> : <Loading />;
  return (
    <>
      <div className="heading">
        <h1>
          {kinds[b.kind]} #{b.id}
        </h1>
        <div className="actions">
          {b.failed + b.partial > 0 && (
            <button
              onClick={() =>
                start(
                  { batchId: b.id },
                  "重试此任务中失败或部分完成的 " + (b.failed + b.partial) + " 家企业？异常入口可能触发 AI 开发和调试。",
                )
              }
            >
              <RotateCw />
              重试异常企业
            </button>
          )}
          <a className="button" href={"#companies?batchId=" + b.id}>
            查看企业
          </a>
          <a className="button primary" href={"#jobs?batchId=" + b.id}>
            查看岗位（{b.jobCount}）
          </a>
        </div>
      </div>
      <ErrorMessage message={error || tasks.error || ""} />
      <section className="panel summary">
        <div className="row">
          <div className="actions">
            <State value={batchState(b)} />
            <small>创建于 {stamp(b.createdAt)}</small>
          </div>
          <Progress batch={b} />
        </div>
        <div className="counts">
          {(Object.keys(states) as Status[]).map((k) => (
            <button
              key={k}
              onClick={() => route.update({ status: route.params.get("status") === k ? "" : k })}
              aria-pressed={route.params.get("status") === k}
            >
              <State value={k} />
              <strong>{b[k]}</strong>
            </button>
          ))}
        </div>
      </section>
      <section className="panel">
        <header className="row">
          <h2>执行明细</h2>
          <div className="actions">
            <SearchBox route={route} title="搜索企业" />
            <select
              aria-label="任务状态"
              value={route.params.get("status") || ""}
              onChange={(e) => route.update({ status: e.target.value })}
            >
              <option value="">全部状态</option>
              {Object.entries(states).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </header>
        {tasks.data ? (
          <>
            {tasks.data.items.length ? (
              tasks.data.items.map((t) => <TaskItem key={t.id} task={t} batchId={b.id} />)
            ) : (
              <Empty title="没有符合条件的企业" />
            )}
            <Pagination
              page={route.page}
              total={tasks.data.total}
              size={size}
              go={(page) => route.update({ page: String(page) })}
            />
          </>
        ) : (
          !tasks.error && <Loading />
        )}
      </section>
    </>
  );
}
