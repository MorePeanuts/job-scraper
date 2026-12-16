import { Workspace, type Route } from "./api";
import { useContext, useEffect, useRef, type ReactNode } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  Play,
  Upload,
  Search,
  X,
} from "lucide-react";

export function Dialog({
  title,
  onClose,
  children,
  mode = "",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  mode?: "drawer" | "nav" | "confirm" | "";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={mode}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="sheet">
        <header className="row">
          <h2>{title}</h2>
          <button className="icon ghost" aria-label="关闭" onClick={onClose}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="136" height="96" viewBox="0 0 136 96" fill="none" aria-hidden>
        <ellipse cx="68" cy="85" rx="51" ry="5" fill="#edf5f3" />
        <path
          d="M29 31h23l7 7h48v42H29z"
          fill="#b4e8d5"
          stroke="#479c83"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <g transform="rotate(-9 70 52)" stroke="#479c83" strokeWidth="1.4">
          <rect x="44" y="16" width="51" height="59" rx="5" fill="white" />
          <path d="M54 27h15m-15 8h30m-30 8h27" strokeLinecap="round" strokeWidth="3" stroke="#94cebe" />
        </g>
        <path
          d="M21 52q-1-5 5-5h83q6 0 5 5l-6 26q-1 5-7 5H34q-6 0-7-5z"
          fill="#e0f7ef"
          stroke="#479c83"
          strokeWidth="1.4"
        />
        <path
          d="M61 62l7 4 7-4m-14 6 7 4 7-4"
          stroke="#479c83"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M106 11v10m-5-5h10M16 34v7m-3-3.5h6"
          stroke="#79c7b3"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="spin" />
      正在加载
    </div>
  );
}

export function ErrorMessage({ message }: { message: string }) {
  return message ? (
    <div className="error" role="alert">
      <CircleAlert />
      {message}
    </div>
  ) : null;
}

export function Pagination({
  page,
  size,
  total,
  go,
}: {
  page: number;
  size: number;
  total: number;
  go: (page: number) => void;
}) {
  if (!total) return null;
  const pages = Math.ceil(total / size);
  return (
    <footer className="row pages">
      <span>共 {total.toLocaleString("zh-CN")} 条</span>
      <div className="actions">
        <button className="icon" disabled={page <= 1} onClick={() => go(page - 1)} aria-label="上一页">
          <ChevronLeft />
        </button>
        <span>
          {page} / {pages}
        </span>
        <button
          className="icon"
          disabled={page >= pages}
          onClick={() => go(page + 1)}
          aria-label="下一页"
        >
          <ChevronRight />
        </button>
      </div>
    </footer>
  );
}

export function SourceLink({ url, children }: { url: string; children?: ReactNode }) {
  if (!/^https?:\/\//i.test(url)) return <>{url}</>;
  return (
    <a className="external" href={url} title={url} target="_blank" rel="noopener noreferrer">
      {children || url}
      <ArrowUpRight />
    </a>
  );
}

export function stamp(value: string) {
  if (!value) return "—";
  return new Date(value)
    .toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replaceAll("/", "-");
}

export function Launch() {
  const { start, overview, openImport } = useContext(Workspace);
  return (
    <div className="actions">
      <button
        disabled={!overview.enabled}
        title={!overview.enabled ? "暂无已启用企业" : ""}
        onClick={() => start({}, "立即更新全部 " + overview.enabled + " 家已启用企业的在聘岗位？")}
      >
        <Play />
        立即采集
      </button>
      <button className="primary" onClick={openImport}>
        <Upload />
        导入企业
      </button>
    </div>
  );
}

export function SearchBox({ route, title }: { route: Route; title: string }) {
  const value = route.params.get("q") || "";
  return (
    <form
      className="search"
      key={value}
      onSubmit={(e) => {
        e.preventDefault();
        route.update({ q: String(new FormData(e.currentTarget).get("q")).trim() });
      }}
    >
      <input
        type="search"
        name="q"
        aria-label={title}
        placeholder={title}
        defaultValue={value}
        onChange={(e) => {
          if (value && !e.target.value) route.update({ q: "" });
        }}
      />
      <button className="ghost icon" aria-label="搜索">
        <Search />
      </button>
    </form>
  );
}
