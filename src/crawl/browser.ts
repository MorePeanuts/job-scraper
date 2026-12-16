import { runtime } from '../runtime.js'
import { chromium } from 'playwright'
import { publicFetch } from './http.js'

// The browser itself has no working outbound proxy. Every permitted request
// is fulfilled from our checked GET client, including redirects and scripts.
export async function render(url: string, html: string) {
  if (!runtime().crawl.browser) throw new Error('动态渲染已关闭')
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    proxy: { server: 'http://127.0.0.1:1', bypass: '<-loopback>' },
    args: [
      '--disable-background-networking',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  })
  // A runaway page can block page.content even after navigation completed.
  const watchdog = setTimeout(() => {
    void browser.close().catch(() => {})
  }, 40000)
  try {
    const ctx = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
    })
    const page = await ctx.newPage()
    await ctx.routeWebSocket('**/*', (socket) => socket.close())
    let requests = 0
    await ctx.route('**/*', async (route) => {
      const req = route.request()
      if (
        req.resourceType() === 'document' &&
        req.url() === url.split('#')[0] &&
        req.frame() === page.mainFrame()
      ) {
        await route.fulfill({
          contentType: 'text/html;charset=utf-8',
          body: html,
        })
        return
      }
      if (
        req.method() !== 'GET' ||
        !['script', 'xhr', 'fetch'].includes(req.resourceType()) ||
        ++requests > 60
      ) {
        await route.abort()
        return
      }
      try {
        const res = await publicFetch(req.url())
        await route.fulfill({
          status: res.status,
          contentType: res.headers.get('content-type') ?? undefined,
          body: Buffer.from(await res.arrayBuffer()),
        })
      } catch {
        await route.abort().catch(() => {})
      }
    })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page
      .waitForLoadState('networkidle', { timeout: 5000 })
      .catch(() => {})
    const rendered = await page.content()
    if (rendered.length > 8 * 1024 * 1024) throw new Error('渲染结果过大')
    return rendered
  } finally {
    clearTimeout(watchdog)
    await browser.close()
  }
}
