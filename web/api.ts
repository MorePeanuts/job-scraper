import { createContext, useContext, useEffect, useState } from "react";
import type { Catalog, Overview } from "../src/api-types";

export async function api<T>(
  path: string,
  payload?: object,
  method = "POST",
  signal?: AbortSignal,
): Promise<T> {
  const json = payload && !(payload instanceof FormData);
  const response = await fetch("/api" + path, {
    signal,
    method: payload ? method : "GET",
    headers: json ? { "Content-Type": "application/json" } : {},
    body: payload instanceof FormData ? payload : JSON.stringify(payload),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(error.message || "请求失败（" + response.status + "）");
  }
  return response.json();
}

export const Revision = createContext(0);
export const Workspace = createContext<{
  overview: Overview;
  catalog: Catalog;
  notify: (message: string) => void;
  start: (input: { companyId?: number; batchId?: number; repair?: boolean }, label: string) => void;
  openImport: () => void;
}>(null!);

export function useData<T>(path: string, poll = 0) {
  const revision = useContext(Revision);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>({ path });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timeout: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await api<T>(path, undefined, undefined, signal);
        if (!signal.aborted) setResult({ path, data });
      } catch (e) {
        if (!signal.aborted)
          setResult((prev) => ({
            path,
            data: path === prev.path ? prev.data : undefined,
            error: (e as Error).message,
          }));
      }
      if (poll && !signal.aborted) timeout = setTimeout(load, poll);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [path, poll, revision]);
  return result.path === path ? result : { path };
}

export function useRoute() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    function changed() {
      setHash(location.hash);
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const [path, query] = hash.slice(1).split("?");
  const [section, id] = path.split("/");
  const params = new URLSearchParams(query);
  const page = Math.max(1, Number(params.get("page")) || 1);
  function update(values: Record<string, string>, replace = false) {
    const next = new URLSearchParams(params);
    next.delete("page");
    for (const [k, v] of Object.entries(values)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    const to = "#" + path + (next.size ? "?" + next : "");
    if (replace) location.replace(to);
    else location.hash = to;
  }
  return { section: section || "overview", id: Number(id), params, page, update };
}

export type Route = ReturnType<typeof useRoute>;
export const size = 20;
