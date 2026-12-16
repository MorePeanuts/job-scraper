import { lookup } from 'node:dns/promises'
import type { LookupFunction } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import ipaddr from 'ipaddr.js'
import { EnvHttpProxyAgent, fetch as request } from 'undici'
import robotsParser from 'robots-parser'

const agent = 'ZhicaiBot'
const maxBytes = 8 * 1024 * 1024
export function limit(key: string, fallback: number, max = 50000) {
  const n = Number(process.env[key])
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback
}
const delay = limit('CRAWL_DELAY_MS', 350, 60000)
const next = new Map<string, number>()

/** Refuse mixed public/private answers. Run on every redirect and again at connect time. */
async function resolvePublic(host: string) {
  const rows = await lookup(host.replace(/^\[|\]$/g, ''), { all: true })
  if (
    !rows.length ||
    rows.some((r) => ipaddr.process(r.address).range() !== 'unicast')
  )
    throw new Error('禁止访问非公网地址')
  return rows
}

const safeLookup: LookupFunction = (host, options, done) => {
  resolvePublic(host).then(
    (rows) => {
      if (options.all) done(null, rows)
      else done(null, rows[0].address, rows[0].family)
    },
    (error) => done(error, ''),
  )
}
// An explicitly configured HTTP(S) proxy is trusted infrastructure. It must
// enforce the same public-only egress policy on its side of the tunnel.
const dispatcher = new EnvHttpProxyAgent({
  connect: { lookup: safeLookup },
  connections: 3,
})

export function webUrl(url: string, base?: string) {
  const u = new URL(url, base)
  if (
    !/^https?:$/.test(u.protocol) ||
    u.port ||
    u.username ||
    u.password ||
    /(^|\.)(localhost|local|internal)\.?$/i.test(u.hostname)
  )
    throw new Error('仅允许公网 HTTP(S) 标准端口，无用户信息')
  return u
}

async function download(u: URL, ms: number) {
  const start = Math.max(Date.now(), next.get(u.hostname) ?? 0)
  next.set(u.hostname, start + ms)
  if (start > Date.now()) await sleep(start - Date.now())
  const response = await request(u, {
    dispatcher,
    redirect: 'manual',
    headers: { 'user-agent': agent + '/1.0' },
    signal: AbortSignal.timeout(20000),
  })
  const chunks: Uint8Array[] = []
  let size = 0
  if (response.body) {
    for await (const buffer of response.body) {
      size += buffer.length
      if (size > maxBytes) throw new Error('网页响应超过 8 MiB')
      chunks.push(buffer)
    }
  }
  const result = new Response(size ? Buffer.concat(chunks) : null, {
    status: response.status,
    headers: {
      'content-type':
        response.headers.get('content-type') ?? 'application/octet-stream',
    },
  })
  const location = response.headers.get('location')
  if (location) result.headers.set('location', location)
  Object.defineProperty(result, 'url', { value: u.href })
  return result
}

type Robots = ReturnType<typeof robotsParser>
const policies = new Map<string, { expires: number; rules: Promise<Robots> }>()

async function policy(origin: string) {
  const entry = policies.get(origin)
  if (entry && entry.expires > Date.now()) return entry.rules
  const rules = (async () => {
    let u = new URL('/robots.txt', origin)
    for (let count = 0; count < 5; count++) {
      await resolvePublic(u.hostname)
      const res = await download(u, delay)
      if (res.status >= 500 || [401, 403, 429].includes(res.status))
        throw new Error('robots.txt 暂不可用 HTTP ' + res.status)
      const redirect = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && redirect) {
        u = webUrl(redirect, u.href)
        continue
      }
      const body = res.ok ? await res.text() : ''
      return robotsParser(
        origin + '/robots.txt',
        /^\s*</.test(body) ? '' : body,
      )
    }
    throw new Error('robots.txt 重定向过多')
  })()
  policies.set(origin, { expires: Date.now() + 3600000, rules })
  rules.catch(() => policies.delete(origin))
  return rules
}

export async function publicFetch(url: string): Promise<Response> {
  let u = webUrl(url)
  for (let count = 0; count < 6; count++) {
    await resolvePublic(u.hostname)
    const rules = await policy(u.origin)
    if (rules.isAllowed(u.href, agent) === false)
      throw new Error('站点 robots.txt 不允许采集该路径')
    const ms = Math.max(delay, (rules.getCrawlDelay(agent) || 0) * 1000)
    if (ms > 60000) throw new Error('站点抓取间隔超过 60 秒，请人工确认')
    const res = await download(u, ms)
    const redirect = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && redirect) {
      u = webUrl(redirect, u.href)
      continue
    }
    return res
  }
  throw new Error('重定向过多')
}

export async function read(url: string) {
  const response = await publicFetch(url)
  if (!response.ok)
    throw new Error('HTTP ' + response.status + ' · ' + new URL(url).hostname)
  return response
}
