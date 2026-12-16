import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  LayoutGrid,
  BriefcaseBusiness,
  Building2,
  ListChecks,
  PanelLeftOpen,
  CalendarDays,
  RefreshCw,
  CheckCircle2,
  ArrowRight,
  Cpu,
  Settings2,
  ChevronRight,
  X,
} from "lucide-react";
import type { Catalog, Overview } from "../src/api-types";
import { api, Revision, Workspace, useRoute, useData } from "./api";
import { Dialog, ErrorMessage, Loading } from "./ui";
import { Dashboard, Import } from "./dashboard";
import { Batches, BatchDetail } from "./tasks";
import { Records } from "./records";
import { Settings } from "./settings";
import "./style.css";

const nav = [
  { key: "overview", label: "采集概览", Icon: LayoutGrid },
  { key: "batches", label: "采集任务", Icon: ListChecks },
  { key: "companies", label: "企业库", Icon: Building2 },
  { key: "jobs", label: "岗位库", Icon: BriefcaseBusiness },
  { key: "settings", label: "系统设置", Icon: Settings2 },
];
type Request = {
  input: { companyId?: number; batchId?: number; repair?: boolean };
  label: string;
};

function Console({ refresh }: { refresh: () => void }) {
  const route = useRoute();
  const current = nav.find((n) => n.key === route.section) || nav[0];
  const { data: overview, error } = useData<Overview>("/overview", 15000);
  const catalog = useData<Catalog>("/catalog");
  const [menu, openMenu] = useState(false);
  const [importing, showImport] = useState(false);
  const [request, setRequest] = useState<Request>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [toast, setToast] = useState("");
  const [spinning, setSpinning] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timeout);
  }, [toast]);
  function notify(message: string) {
    setToast(message);
    refresh();
  }
  function start(input: Request["input"], label: string) {
    setFailure("");
    setRequest({ input, label });
  }
  async function run() {
    setBusy(true);
    try {
      const { batchId } = await api<{ batchId: number }>(
        "/run",
        request!.input,
      );
      location.hash = "batches/" + batchId;
      setRequest(undefined);
      notify("已创建采集任务 #" + batchId);
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const navigation = (
    <>
      <a className="brand" href="#overview" onClick={() => openMenu(false)}>
        <img src="/mark.svg" alt="" width={34} height={34} />
        职采
      </a>
      <nav>
        {nav.map(({ key, Icon, label }) => (
          <a
            key={key}
            href={"#" + key}
            aria-current={current.key === key ? "page" : undefined}
            onClick={() => openMenu(false)}
          >
            <Icon /> {label}
          </a>
        ))}
      </nav>
      {overview && (
        <a
          className="provider"
          href="#settings"
          title="配置 AI 服务"
          onClick={() => openMenu(false)}
        >
          <div className="row">
            <span>
              <Cpu />
              AI 服务
            </span>
            <span className={overview.ai.configured ? "online" : ""}>
              {overview.ai.configured ? "已配置" : "未配置"}
            </span>
          </div>
          <b>
            {overview.ai.provider === "deepseek" ? "DeepSeek" : "Responses API"}
            <ChevronRight />
          </b>
          <small>{overview.ai.model || "点击配置"}</small>
        </a>
      )}
    </>
  );
  return (
    <>
      <aside className="rail">{navigation}</aside>
      {menu && (
        <Dialog title="导航" mode="nav" onClose={() => openMenu(false)}>
          {navigation}
        </Dialog>
      )}
      <div className="workspace">
        <header className="row bar">
          <div className="actions">
            <button
              aria-label="打开导航"
              className="mobile ghost icon"
              onClick={() => openMenu(true)}
            >
              <PanelLeftOpen />
            </button>
            <span className="crumb">招聘采集管理</span>
            <span className="divider">/</span>
            <a href={"#" + current.key}>{current.label}</a>
            {current.key === "batches" && !!route.id && (
              <>
                <span className="divider">/</span>#{route.id}
              </>
            )}
          </div>
          <div className="actions">
            <span className="today">
              <CalendarDays />
              {new Date().toLocaleDateString("zh-CN", {
                timeZone: "Asia/Shanghai",
                year: "numeric",
                month: "long",
                day: "numeric",
                weekday: "short",
              })}
            </span>
            <button
              aria-label="刷新数据"
              title="刷新数据"
              className="ghost icon"
              onClick={() => {
                refresh();
                setSpinning(true);
                setTimeout(() => setSpinning(false), 700);
              }}
            >
              <RefreshCw className={spinning ? "spin" : ""} />
            </button>
          </div>
        </header>
        <main>
          <ErrorMessage message={error || catalog.error || ""} />
          {overview && catalog.data ? (
            <Workspace.Provider
              value={{
                overview,
                catalog: catalog.data,
                start,
                notify,
                openImport: () => showImport(true),
              }}
            >
              {current.key === "overview" ? (
                <Dashboard />
              ) : current.key === "settings" ? (
                <Settings />
              ) : current.key === "batches" ? (
                route.id ? (
                  <BatchDetail route={route} key={route.id} />
                ) : (
                  <Batches route={route} />
                )
              ) : (
                <Records route={route} key={current.key} />
              )}
              {importing && <Import close={() => showImport(false)} />}
            </Workspace.Provider>
          ) : (
            !error && !catalog.error && <Loading />
          )}
        </main>
      </div>
      {request && (
        <Dialog
          title="确认采集"
          mode="confirm"
          onClose={() => !busy && setRequest(undefined)}
        >
          <section>
            <p>{request.label}</p>
            <ErrorMessage message={failure} />
          </section>
          <footer>
            <button disabled={busy} onClick={() => setRequest(undefined)}>
              取消
            </button>
            <button className="primary" disabled={busy} onClick={run}>
              开始采集
              <ArrowRight />
            </button>
          </footer>
        </Dialog>
      )}
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 />
          {toast}
          <button
            className="icon ghost"
            aria-label="关闭提示"
            onClick={() => setToast("")}
          >
            <X />
          </button>
        </div>
      )}
    </>
  );
}

function App() {
  const [revision, setRevision] = useState(0);
  return (
    <Revision.Provider value={revision}>
      <Console refresh={() => setRevision((r) => r + 1)} />
    </Revision.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
