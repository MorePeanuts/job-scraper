import { useContext, useState } from "react";
import {
  Building2,
  BriefcaseBusiness,
  ArrowUpRight,
  ArrowRight,
  CalendarClock,
  ClipboardList,
  CirclePlus,
  Download,
  FileSpreadsheet,
  Files,
  Upload,
} from "lucide-react";
import type { Overview, Schedule } from "../src/api-types";
import { api, Workspace } from "./api";
import { Dialog, ErrorMessage, Launch, stamp } from "./ui";
import { BatchTable } from "./tasks";

function Trend({ trend }: Pick<Overview, "trend">) {
  const step = Math.max(1, Math.ceil(Math.max(...trend.map((p) => p.count)) / 3));
  const sum = trend.reduce((n, p) => n + p.count, 0);
  return (
    <section className="panel stats">
      <header className="row">
        <h2>近 7 日新增岗位</h2>
        <span>共 {sum.toLocaleString()} 个</span>
      </header>
      <div className="chart">
        {[3, 2, 1, 0].map((i) => (
          <div key={i} className="line">
            <small>{i * step}</small>
          </div>
        ))}
        <div className="bars">
          {trend.map(({ date, count }) => (
            <div key={date} title={date + " 新增 " + count + " 个岗位"}>
              {!!count && (
                <i style={{ height: (count / (step * 3)) * 100 + "%" }}>
                  <span>{count}</span>
                </i>
              )}
              <small>{date.slice(-5).replace("-", "/")}</small>
            </div>
          ))}
        </div>
        {!sum && <span className="no-trend">近 7 日暂无新增岗位</span>}
      </div>
    </section>
  );
}

function Daily({ schedule, enabled }: Pick<Overview, "schedule" | "enabled">) {
  const { notify } = useContext(Workspace);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [time, setTime] = useState(schedule.time);
  const [on, setOn] = useState(schedule.enabled);
  const now = stamp(new Date().toISOString());
  const catchUp = on && time && schedule.lastDate !== now.slice(0, 10) && time <= now.slice(11);
  const changed = time !== schedule.time || on !== schedule.enabled;
  async function save() {
    setError("");
    setBusy(true);
    try {
      await api<Schedule>("/schedule", { time, enabled: on }, "PUT");
      notify("定时采集设置已保存");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel daily">
      <header className="row">
        <h2>
          <CalendarClock />
          定时采集
        </h2>
        <button
          role="switch"
          aria-label="启用定时采集"
          className="switch"
          aria-checked={on}
          disabled={busy}
          onClick={() => setOn(!on)}
        />
      </header>
      <p>
        每日更新 <b>{enabled.toLocaleString()}</b> 家已启用企业的在聘岗位。
      </p>
      <label>
        <span>执行时间 · 北京时间</span>
        <span className="time-input">
          <input
            type="time"
            aria-label="执行时间"
            value={time}
            disabled={busy}
            onChange={(e) => setTime(e.target.value)}
          />
        </span>
      </label>
      {changed && catchUp && <div className="notice">今天的执行时间已过，保存后系统将自动补采。</div>}
      <ErrorMessage message={error} />
      <div className="row">
        <small>
          {changed
            ? "修改后请保存"
            : schedule.enabled
              ? "每日 " + schedule.time + " 运行"
              : "定时采集已关闭"}
        </small>
        <button className={changed ? "primary" : ""} disabled={!changed || !time || busy} onClick={save}>
          保存设置
        </button>
      </div>
    </section>
  );
}

export function Dashboard() {
  const { overview: data } = useContext(Workspace);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const cards = [
    { label: "已收录企业", value: data.companies, Icon: Building2, link: "companies", tone: "green" },
    {
      label: "在聘岗位",
      value: data.jobs,
      Icon: BriefcaseBusiness,
      link: "jobs?active=1",
      tone: "blue",
    },
    {
      label: "今日新增岗位",
      value: data.newToday,
      Icon: CirclePlus,
      link: "jobs?since=" + today,
      tone: "purple",
    },
    {
      label: "待复核岗位",
      value: data.reviewJobs,
      Icon: ClipboardList,
      link: "jobs?review=1&active=1",
      tone: "amber",
    },
  ];
  return (
    <>
      <div className="heading">
        <h1>采集概览</h1>
        <Launch />
      </div>
      <div className="metrics">
        {cards.map(({ label, value, Icon, link, tone }) => (
          <a key={label} href={"#" + link} className="panel metric">
            <span className={"tile " + tone}>
              <Icon />
            </span>
            <div>
              <span>{label}</span>
              <strong>{value.toLocaleString()}</strong>
            </div>
            <ArrowUpRight />
          </a>
        ))}
      </div>
      <div className="columns">
        <Trend trend={data.trend} />
        <Daily
          key={data.schedule.time + String(data.schedule.enabled)}
          schedule={data.schedule}
          enabled={data.enabled}
        />
      </div>
      <section className="panel">
        <header className="row">
          <h2>最近采集任务</h2>
          <a className="link" href="#batches">
            全部任务
            <ArrowRight />
          </a>
        </header>
        <BatchTable batches={data.batches} />
      </section>
    </>
  );
}

export function Import({ close }: { close: () => void }) {
  const { notify, overview } = useContext(Workspace);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  async function send() {
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      if (file) body.set("file", file);
      const { batchId, total } = await api<{ batchId: number; total: number }>(
        "/import",
        paste ? { text } : body,
      );
      location.hash = "batches/" + batchId;
      close();
      notify("已创建适配任务，共 " + total + " 家企业");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="导入企业" onClose={() => !busy && close()}>
      <section>
        <p>提交名单后，系统将调研企业信息、适配招聘入口并采集首批岗位。可在采集任务中查看进度与结果。</p>
        {!overview.ai.configured && (
          <p className="notice">尚未配置 AI 服务。自动调研与智能解析可能无法完成，请提供招聘入口。</p>
        )}
        <div className="tabs">
          <button disabled={busy} aria-pressed={!paste} onClick={() => setPaste(false)}>
            <FileSpreadsheet />
            上传表格
          </button>
          <button disabled={busy} aria-pressed={paste} onClick={() => setPaste(true)}>
            <Files />
            粘贴名单
          </button>
        </div>
        {paste ? (
          <>
            <textarea
              rows={6}
              aria-label="企业名单"
              placeholder={"示例\n腾讯\n企业全称,https://example.com/jobs"}
              value={text}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
            />
            <p>每行一家企业，名称后可用逗号或制表符分隔招聘链接。</p>
          </>
        ) : (
          <>
            <label
              className={"drop" + (over ? " over" : "")}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                if (!busy) setFile(e.dataTransfer.files[0]);
              }}
            >
              <input
                type="file"
                accept=".xlsx,.csv"
                disabled={busy}
                onChange={(e) => setFile(e.target.files?.[0])}
              />
              {file ? <FileSpreadsheet /> : <Upload />}
              <b>{file?.name || "点击选择或拖入文件"}</b>
              <span>{file ? "点击重新选择文件" : "支持 XLSX、UTF-8 CSV，最大 16 MB"}</span>
            </label>
            <p>首列填写企业名称，后续列可填写招聘链接。也可使用完整公司导入模板。每次至多 10,000 行。</p>
            <a className="link" href="/api/template.xlsx" download>
              <Download />
              下载名单模板
            </a>
          </>
        )}
        <ErrorMessage message={error} />
      </section>
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary" disabled={busy || !(paste ? text.trim() : file)} onClick={send}>
          {busy ? "提交中…" : "开始适配"}
        </button>
      </footer>
    </Dialog>
  );
}
