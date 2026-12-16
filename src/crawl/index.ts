import { generic } from './html.js'
import type { CrawlInput, CrawlResult } from '../contracts.js'
import { platform } from './platforms.js'
export { publicFetch } from './http.js'

export async function crawl(input: CrawlInput): Promise<CrawlResult> {
  const result = platform(input)
  if (result) return result
  return generic(input)
}
