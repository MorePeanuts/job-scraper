import { runtime } from "../runtime.js";
import { chromium } from "playwright";
import { publicFetch } from "./http.js";

// The browser itself has no working outbound proxy. Every permitted request
// is fulfilled from our checked GET client, including redirects and scripts.
export async function render(
  url: string,
  html: string,
  data: string[] = [],
  observed?: string[],
) {
  if (!runtime().crawl.browser) throw new Error("动态渲染已关闭");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    proxy: { server: "http://127.0.0.1:1", bypass: "<-loopback>" },
    args: [
      "--disable-background-networking",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
  // A runaway page can block page.content even after navigation completed.
  const watchdog = setTimeout(() => {
    void browser.close().catch(() => {});
  }, 40000);
  try {
    const ctx = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await ctx.newPage();
    await ctx.routeWebSocket("**/*", (socket) => socket.close());
    let requests = 0;
    await ctx.route("**/*", async (route) => {
      const req = route.request();
      if (
        req.resourceType() === "document" &&
        req.url() === url.split("#")[0] &&
        req.frame() === page.mainFrame()
      ) {
        await route.fulfill({
          contentType: "text/html;charset=utf-8",
          body: html,
        });
        return;
      }
      if (
        observed &&
        observed.length < 12 &&
        ["xhr", "fetch"].includes(req.resourceType())
      ) {
        const endpoint = new URL(req.url());
        if (
          endpoint.origin === new URL(url).origin &&
          /job|position|recruit|vacanc|career|postList/i.test(endpoint.pathname)
        ) {
          const query = [...endpoint.searchParams.keys()].filter(
            (k) =>
              /^[\w-]{1,32}$/.test(k) &&
              !/token|key|auth|sign|secret|session/i.test(k),
          );
          const entry =
            req.method() +
            " " +
            endpoint.pathname.slice(0, 180) +
            " 参数名 " +
            query.join(",");
          if (!observed.includes(entry)) observed.push(entry);
        }
      }
      if (
        req.method() !== "GET" ||
        !["script", "xhr", "fetch"].includes(req.resourceType()) ||
        ++requests > 60
      ) {
        await route.abort();
        return;
      }
      try {
        const res = await publicFetch(req.url());
        const bytes = Buffer.from(await res.arrayBuffer());
        if (
          res.ok &&
          data.length < 4 &&
          bytes.length < 2_000_000 &&
          ["xhr", "fetch"].includes(req.resourceType()) &&
          /job|position|career|recruit|vacanc/i.test(
            new URL(req.url()).pathname,
          ) &&
          /json/i.test(res.headers.get("content-type") || "")
        ) {
          try {
            const rows = apiRows(JSON.parse(bytes.toString("utf8")));
            if (rows) data.push(rows);
          } catch {
            /* Non-JSON and unstructured application state stay out of prompts. */
          }
        }
        await route.fulfill({
          status: res.status,
          contentType: res.headers.get("content-type") ?? undefined,
          body: bytes,
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page
      .waitForLoadState("networkidle", { timeout: 5000 })
      .catch(() => {});
    const rendered = await page.content();
    if (rendered.length > 8 * 1024 * 1024) throw new Error("渲染结果过大");
    return rendered;
  } finally {
    clearTimeout(watchdog);
    await browser.close();
  }
}

// Project observed public vacancies into inert HTML for the same extraction
// program. Never expose a raw response, URL parameters, or headers to the AI.
export function apiRows(json: unknown) {
  const escape = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const rows: string[] = [];
  let budget = 5000;
  function visit(node: unknown, depth = 0) {
    if (
      !node ||
      typeof node !== "object" ||
      depth > 6 ||
      --budget <= 0 ||
      rows.length >= 100
    )
      return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 100)) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const obj = item as Record<string, unknown>;
        const field = (names: string[]) => {
          for (const name of names)
            if (typeof obj[name] === "string" && obj[name])
              return escape(obj[name].slice(0, 5000));
          return "";
        };
        const title = field([
          "jobName",
          "jobTitle",
          "positionName",
          "title",
          "postName",
        ]);
        const body = field([
          "jobDescription",
          "description",
          "responsibility",
          "jobDuty",
          "jobDesc",
        ]);
        if (title && body.length > 24 && title.length <= 150) {
          const requirements = field([
            "qualification",
            "requirements",
            "requirement",
            "jobRequirement",
          ]);
          rows.push(
            '<article class="vacancy"><h3>' +
              title +
              "</h3><section>" +
              body +
              "</section><p>" +
              requirements +
              "</p><span>" +
              field(["cityName", "location", "workPlace"]) +
              "</span></article>",
          );
        }
      }
    } else
      for (const [k, v] of Object.entries(node).slice(0, 100))
        if (!/recommend|related|suggest/i.test(k)) visit(v, depth + 1);
  }
  visit(json);
  return rows.join("");
}
