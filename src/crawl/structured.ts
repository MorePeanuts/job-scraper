import type { CheerioAPI } from 'cheerio'
import { z } from 'zod'
import { plainText } from './platforms.js'
import { webUrl } from './http.js'
import type { RawJob } from '../contracts.js'

const posting = z.object({
  title: z.string().trim().min(1),
  url: z.string().nullish(),
  description: z.string().trim().min(1),
  identifier: z
    .union([z.string(), z.object({ value: z.union([z.string(), z.number()]) })])
    .nullish(),
  datePosted: z.string().nullish(),
  validThrough: z.string().nullish(),
  jobLocation: z.unknown().optional(),
})

function date(raw?: string | null) {
  if (!raw) return ''
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) return raw
  if (!/(?:z|[+-]\d\d:?\d\d)$/i.test(raw)) return raw.slice(0, 10)
  const dt = Date.parse(raw)
  return Number.isFinite(dt)
    ? new Date(dt + 8 * 3600_000).toISOString().slice(0, 10)
    : ''
}

function location(raw: unknown): string {
  if (Array.isArray(raw)) return raw.map(location).filter(Boolean).join('，')
  if (typeof raw === 'string') return raw
  if (!raw || typeof raw !== 'object') return ''
  if ('address' in raw) return location(raw.address)
  return ['addressRegion', 'addressLocality']
    .map((k) => (raw as Record<string, unknown>)[k])
    .filter((v) => typeof v === 'string')
    .join('/')
}

export function structured($: CheerioAPI, base: string) {
  const jobs: RawJob[] = []
  let invalid = false
  function visit(x: unknown, depth = 0) {
    if (!x || typeof x !== 'object' || depth > 12) return
    if (Array.isArray(x)) return x.forEach((el) => visit(el, depth + 1))
    const obj = x as Record<string, unknown>
    if ([obj['@type']].flat().includes('JobPosting')) {
      const parsed = posting.safeParse(x)
      if (!parsed.success) {
        invalid = true
        return
      }
      const j = parsed.data
      const id =
        typeof j.identifier === 'object' ? j.identifier?.value : j.identifier
      const url = webUrl(j.url || base, base).href
      jobs.push({
        url,
        id: id != null ? String(id) : j.url ? undefined : url + '#' + j.title,
        title: j.title,
        text: plainText(j.description),
        fields: {
          发布时间: date(j.datePosted),
          截止时间: date(j.validThrough),
          地点: location(j.jobLocation),
        },
      })
    }
    for (const key of [
      '@graph',
      'itemListElement',
      'item',
      'mainEntity',
      'hasPart',
    ])
      visit(obj[key], depth + 1)
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html() ?? ''
    try {
      visit(JSON.parse(raw))
    } catch {
      if (raw.includes('JobPosting')) invalid = true
    }
  })
  return { jobs, invalid }
}
