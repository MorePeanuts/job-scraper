import {
  providerEfforts,
  minContext,
  maxContext,
  type Effort,
} from "../src/model-options";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Globe2,
  LoaderCircle,
  PlugZap,
  RotateCcw,
  Save,
  SlidersHorizontal,
} from "lucide-react";
import { api, useData, Workspace } from "./api";
import { ErrorMessage, Loading } from "./ui";
import type { CrawlSettings, Provider, SettingsView } from "../src/api-types";

export function Settings() {
  const { data, error } = useData<SettingsView>("/settings");
  return (
    <>
      <div className="heading">
        <h1>系统设置</h1>
      </div>
      {error ? (
        <ErrorMessage message={error} />
      ) : data ? (
        <Forms initial={data} />
      ) : (
        <Loading />
      )}
    </>
  );
}

function Switch({
  title,
  description,
  on,
  change,
}: {
  title: string;
  description: string;
  on: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <div className="setting-switch">
      <div>
        <strong>{title}</strong>
        <small>{description}</small>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label={title}
        aria-checked={on}
        onClick={() => change(!on)}
      />
    </div>
  );
}

function NumberField({
  label,
  value,
  set,
  min = 1,
  max,
  unit,
  step = 1,
}: {
  label: string;
  value: number;
  set: (v: number) => void;
  min?: number;
  max: number;
  unit: string;
  step?: number;
}) {
  return (
    <label>
      {label}
      <div className="unit-input">
        <input
          aria-label={label}
          type="number"
          min={min}
          max={max}
          step={step}
          required
          value={value || ""}
          onChange={(e) => set(Number(e.target.value))}
        />
        <span>{unit}</span>
      </div>
    </label>
  );
}

// Keep only mask characters in the text field. The API accepts printable ASCII,
// so a bullet is never part of a key. The caret separates the edit from the
// unchanged suffix, including when a selection is deleted or replaced.
function editKey(input: HTMLInputElement, previous: string) {
  const { value } = input;
  const caret = input.selectionStart ?? value.length;
  const left = value.slice(0, caret);
  const inserted = left.replace(/^•+/, "");
  const prefix = caret - inserted.length;
  const suffix = value.length - caret;
  const next =
    previous.slice(0, prefix) +
    inserted +
    previous.slice(previous.length - suffix);
  input.value = "•".repeat(next.length);
  input.setSelectionRange(caret, caret);
  return next;
}

function base(url: string) {
  return url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/responses$/, "")
    .replace(/\/+$/, "");
}
const effortLabels: Record<Effort, string> = {
  auto: "跟随模型默认",
  none: "关闭（none）",
  minimal: "极低（minimal）",
  low: "低（low）",
  medium: "中（medium）",
  high: "高（high）",
  xhigh: "极高（xhigh）",
  max: "最高（max）",
};

function aiValues(ai: SettingsView["ai"], provider: Provider) {
  const { model, search, baseUrl, reasoningEffort, contextLength } =
    ai[provider];
  return {
    provider,
    reasoningEffort,
    contextLength,
    model,
    search,
    baseUrl,
    key: "",
    timeoutMs: ai.timeoutMs,
    concurrency: ai.concurrency,
  };
}
type Group = "ai" | "crawl";
function Forms({ initial }: { initial: SettingsView }) {
  const { notify } = useContext(Workspace);
  const [saved, setSaved] = useState(initial);
  const [ai, setAi] = useState(() => aiValues(initial.ai, initial.ai.provider));
  const [crawl, setCrawl] = useState(initial.crawl);
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState({ group: "", text: "" });
  const [test, setTest] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const custom = ai.provider === "responses";
  const profile = saved.ai[ai.provider];
  const same = base(ai.baseUrl) === profile.baseUrl;
  const keep = profile.hasKey && same;
  const dirtyAi =
    JSON.stringify(ai) !==
    JSON.stringify(aiValues(saved.ai, saved.ai.provider));
  const dirtyCrawl = Object.keys(crawl).some(
    (k) =>
      crawl[k as keyof CrawlSettings] !== saved.crawl[k as keyof CrawlSettings],
  );
  useEffect(() => {
    if (initial.version > saved.version && !dirtyAi && !dirtyCrawl) {
      setSaved(initial);
      setAi(aiValues(initial.ai, initial.ai.provider));
      setCrawl(initial.crawl);
      setTest("");
    }
  }, [initial, saved.version, dirtyAi, dirtyCrawl]);
  function change(diff: Partial<typeof ai>) {
    setTest("");
    if (failure.group === "ai") setFailure({ group: "", text: "" });
    setAi({ ...ai, ...diff });
  }
  function choose(name: Provider) {
    if (name === ai.provider) return;
    change({
      ...aiValues(saved.ai, name),
      concurrency: ai.concurrency,
      timeoutMs: ai.timeoutMs,
    });
  }
  async function apply(group: Group, action: "save" | "reset" | "test") {
    if (busy) return;
    if (
      action === "reset" &&
      !window.confirm(
        group === "ai"
          ? "清除后台保存的两套 AI 配置及密钥，恢复部署时的设置？"
          : "恢复部署时的采集策略？",
      )
    )
      return;
    setBusy(group + action);
    setFailure({ group: "", text: "" });
    const version = saved.version;
    if (group === "ai") setTest("");
    try {
      if (action === "test") {
        const { elapsedMs } = await api<{ elapsedMs: number }>(
          "/settings/test",
          { version, ...ai },
        );
        setTest(
          "连接成功 · " +
            (elapsedMs / 1000).toFixed(2) +
            " 秒" +
            (dirtyAi ? "，当前修改尚未保存" : ""),
        );
        return;
      }
      const next =
        action === "reset"
          ? await api<SettingsView>("/settings/reset", { group, version })
          : await api<SettingsView>(
              "/settings/" + group,
              { version, ...(group === "ai" ? ai : crawl) },
              "PUT",
            );
      setSaved(next);
      if (group === "ai") setAi(aiValues(next.ai, next.ai.provider));
      else setCrawl(next.crawl);
      notify(
        (group === "ai" ? "AI 服务" : "采集策略") +
          (action === "reset" ? "已恢复部署默认值" : "已保存"),
      );
    } catch (e) {
      setFailure({ group, text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }
  function header(group: Group, title: string, icon: ReactNode) {
    const changed = group === "ai" ? saved.aiCustomized : saved.crawlCustomized;
    return (
      <header className="row">
        <h2>
          {icon}
          {title}
        </h2>
        {changed ? (
          <button
            type="button"
            className="link"
            disabled={!!busy}
            onClick={() => apply(group, "reset")}
          >
            <RotateCcw />
            恢复部署默认值
          </button>
        ) : (
          <small>
            {(group === "ai" ? dirtyAi : dirtyCrawl)
              ? "修改尚未保存"
              : "使用部署默认值"}
          </small>
        )}
      </header>
    );
  }
  function footer(group: Group) {
    const isAI = group === "ai";
    return (
      <footer>
        {failure.group === group && <ErrorMessage message={failure.text} />}
        {isAI && test && (
          <span role="status" className="test-success">
            <CheckCircle2 />
            {test}
          </span>
        )}
        <div className="actions">
          {isAI && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                form.current?.reportValidity() && apply("ai", "test")
              }
            >
              {busy === "aitest" ? (
                <>
                  <LoaderCircle className="spin" />
                  测试中…
                </>
              ) : (
                <>
                  <PlugZap />
                  测试连接
                </>
              )}
            </button>
          )}
          <button
            className="primary"
            type="submit"
            disabled={!!busy || !(isAI ? dirtyAi : dirtyCrawl)}
          >
            <Save />
            {busy === group + "save"
              ? "保存中…"
              : isAI
                ? "保存 AI 设置"
                : "保存采集策略"}
          </button>
        </div>
      </footer>
    );
  }
  return (
    <>
      <div className="settings-grid">
        <form
          className="panel settings-form"
          ref={form}
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void apply("ai", "save");
          }}
        >
          {header("ai", "AI 服务", <Cpu />)}
          <fieldset disabled={!!busy}>
            <div className="providers" role="group" aria-label="选择 AI 服务">
              {(["deepseek", "responses"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={ai.provider === p}
                  onClick={() => choose(p)}
                >
                  <span>
                    {p === "deepseek" ? "DeepSeek 官方" : "自定义 API"}
                    <small>
                      {p === "deepseek" ? "Chat Completions" : "Responses API"}
                    </small>
                  </span>
                  {ai.provider === p && <Check />}
                </button>
              ))}
            </div>
            {custom && (
              <label>
                网关地址
                <input
                  type="url"
                  aria-label="网关地址"
                  value={ai.baseUrl}
                  onChange={(e) => change({ baseUrl: e.target.value, key: "" })}
                  placeholder="https://gateway.example.com/v1"
                  required
                  autoComplete="off"
                  spellCheck={false}
                />
                <small>
                  填写 HTTPS 基址或以 /responses 结尾的完整地址。
                  {!same && profile.hasKey
                    ? "地址已更改，请重新输入密钥。"
                    : ""}
                </small>
              </label>
            )}
            <div className="credentials">
              <div className="setting-pair">
                <label>
                  模型名称
                  <input
                    aria-label="模型名称"
                    value={ai.model}
                    onChange={(e) => change({ model: e.target.value })}
                    maxLength={160}
                    placeholder={
                      custom ? "填写网关提供的模型 ID" : "deepseek-flash"
                    }
                    required
                    spellCheck={false}
                  />
                </label>
                <label>
                  API 密钥
                  <input
                    key={ai.provider}
                    aria-label="API 密钥"
                    type="text"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-1p-ignore="true"
                    data-lpignore="true"
                    data-bwignore="true"
                    value={"•".repeat(ai.key.length)}
                    onChange={(e) =>
                      change({ key: editKey(e.currentTarget, ai.key) })
                    }
                    required={!keep}
                    maxLength={4096}
                    placeholder={
                      keep
                        ? profile.customKey
                          ? "已保存，留空不变"
                          : "使用环境密钥，留空不变"
                        : "输入此服务的 API Key"
                    }
                  />
                </label>
              </div>
              <small>
                {custom
                  ? "仅使用可信网关。企业名称、公开页面片段和岗位摘要会发给该服务。"
                  : "密钥仅用于 DeepSeek 官方接口，不与自定义网关共用。"}
              </small>
            </div>
            <div className="model-options">
              <div className="setting-pair">
                <label>
                  推理强度
                  <select
                    aria-label="推理强度"
                    value={ai.reasoningEffort}
                    onChange={(e) =>
                      change({ reasoningEffort: e.target.value as Effort })
                    }
                  >
                    {providerEfforts[ai.provider].map((effort) => (
                      <option key={effort} value={effort}>
                        {effortLabels[effort]}
                      </option>
                    ))}
                  </select>
                </label>
                {custom ? (
                  <label>
                    上下文长度
                    <div className="unit-input">
                      <input
                        aria-label="上下文长度"
                        type="number"
                        min={minContext}
                        max={maxContext}
                        step={1}
                        value={ai.contextLength ?? ""}
                        placeholder="自动"
                        onChange={(e) =>
                          change({
                            contextLength:
                              e.target.value === ""
                                ? null
                                : Number(e.target.value),
                          })
                        }
                      />
                      <span>tokens</span>
                    </div>
                  </label>
                ) : (
                  <small>
                    推理强度越高，响应可能越慢。批量处理可选择关闭或低。
                  </small>
                )}
              </div>
              {custom && (
                <small>
                  按模型支持的总 token
                  数填写，留空沿用默认分批。手动设置时预留约 25%
                  用于推理和回答。网关不支持推理参数时选“跟随模型默认”。
                </small>
              )}
            </div>
            <Switch
              title="联网搜索"
              on={ai.search}
              change={(search) => change({ search })}
              description={
                custom
                  ? "仅在网关支持 web_search 工具时开启。"
                  : "调研时检索企业和招聘入口，可能产生额外费用。"
              }
            />
            <div className="setting-pair">
              <NumberField
                label="请求超时"
                value={ai.timeoutMs / 1000}
                max={600}
                step={0.001}
                unit="秒"
                set={(v) => change({ timeoutMs: Math.round(v * 1000) })}
              />
              <NumberField
                label="AI 并发上限"
                value={ai.concurrency}
                max={32}
                unit="个请求"
                set={(concurrency) => change({ concurrency })}
              />
            </div>
            <small>测试连接会发送一条简短的模型请求，不会保存修改。</small>
          </fieldset>
          {footer("ai")}
        </form>
        <div className="settings-side">
          <form
            className="panel settings-form"
            onSubmit={(e) => {
              e.preventDefault();
              void apply("crawl", "save");
            }}
          >
            {header("crawl", "采集策略", <SlidersHorizontal />)}
            <fieldset disabled={!!busy}>
              <div className="setting-pair">
                <NumberField
                  label="同时采集企业数"
                  max={16}
                  value={crawl.workers}
                  set={(workers) => setCrawl({ ...crawl, workers })}
                  unit="家"
                />
                <NumberField
                  label="同站请求间隔"
                  max={60000}
                  value={crawl.delayMs}
                  set={(delayMs) => setCrawl({ ...crawl, delayMs })}
                  unit="毫秒"
                />
              </div>
              <div className="setting-pair">
                <NumberField
                  label="单入口岗位上限"
                  max={50000}
                  value={crawl.maxJobs}
                  set={(maxJobs) => setCrawl({ ...crawl, maxJobs })}
                  unit="条"
                />
                <NumberField
                  label="单入口页数上限"
                  max={1000}
                  value={crawl.maxPages}
                  set={(maxPages) => setCrawl({ ...crawl, maxPages })}
                  unit="页"
                />
              </div>
              <small>
                因上限未采完时，任务标为部分完成，缺失岗位不会自动下架。
              </small>
              <Switch
                title="动态网页渲染"
                on={crawl.browser}
                change={(browser) => setCrawl({ ...crawl, browser })}
                description="需要时启动 Chromium 加载页面，增加内存占用。"
              />
            </fieldset>
            {footer("crawl")}
          </form>
          <section className="panel settings-note">
            <h3>
              <Globe2 />
              生效范围
            </h3>
            <p>
              保存后，新开始的企业任务使用新配置。正在采集的企业继续使用原有模型和采集上限。
            </p>
            <a className="link" href="#overview">
              在采集概览调整每日执行时间 <ExternalLink />
            </a>
          </section>
        </div>
      </div>
    </>
  );
}
