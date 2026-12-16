import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generic } from '../src/crawl/html.js'
import { publicFetch } from '../src/crawl/index.js'

const source = {
  company: '测试企业',
  url: 'https://example.org/jobs',
  log: () => {},
}

test('旧规则失效后生成并重用列表规则，跨页读取详情，阻止重复分页引发误下架', async () => {
  const rows = (n: number, next = '') =>
    `<div class="openings"><article><a href="/post/${n}"><strong>岗位${n}</strong></a></article></div>${next}`
  const snapshots: Record<string, string> = {
    '/jobs': rows(1, '<a rel="next" href="?page=2">下一页</a>'),
    '/jobs?page=2': rows(2),
    '/post/1':
      '<main>负责开发招聘信息平台，编写数据处理和质量验证逻辑。</main>',
    '/post/2': '<main>负责后台管理平台的日常巡检，记录和分析异常数据。</main>',
  }
  const read = async (url: string) => ({
    url,
    html: snapshots[url.slice('https://example.org'.length)],
  })
  const result = await generic(
    {
      ...source,
      rule: { kind: 'list', item: '.obsolete' },
      ask: async () => ({
        kind: 'list',
        item: '.openings article',
        link: 'a',
        title: 'strong',
        untrusted: 'bad',
      }),
    },
    read,
  )
  assert.equal(result.complete, true)
  assert.deepEqual(
    result.jobs.map((row) => row.title),
    ['岗位1', '岗位2'],
  )
  assert.equal('untrusted' in result.rule, false)
  snapshots['/jobs?page=2'] = rows(2, '<a rel="next" href="?page=2">下一页</a>')
  const degraded = await generic({ ...source, rule: result.rule }, read)
  assert.equal(degraded.jobs.length, 2)
  assert.equal(degraded.complete, false)
  assert.match(degraded.warning!, /循环/)
})

test('JSON-LD 按北京时间转换截止日期，公告排除无原文依据的岗位并防止整批下架', async () => {
  const one = await generic(source, async (url) => ({
    url,
    html:
      '<script type="application/ld+json">' +
      JSON.stringify({
        '@graph': [
          {
            '@type': 'JobPosting',
            title: '开发实习生',
            description: '<p>开发后台</p>',
            datePosted: '2026-12-10',
            validThrough: '2026-12-20T20:00:00Z',
          },
        ],
      }) +
      '</script>',
  }))
  assert.equal(one.jobs[0].fields?.截止时间, '2026-12-21')
  assert.equal(one.jobs[0].fields?.发布时间, '2026-12-10')
  const announcement = await generic(
    {
      ...source,
      ask: async () => ({
        kind: 'article',
        titles: ['软件工程师', '项目经理', '销售顾问'],
      }),
    },
    async (url) => ({
      url,
      html: '<article>本次招聘软件工程师和项目经理，工作地北京。</article>',
    }),
  )
  assert.deepEqual(
    announcement.jobs.map((job) => job.title),
    ['软件工程师', '项目经理'],
  )
  assert.equal(announcement.complete, false)
})

test('抓取前拦截私网、映射后的本机 IPv6、非标准端口和本地协议', async () => {
  for (const url of [
    'http://[::ffff:127.0.0.1]/',
    'http://10.0.0.1/',
    'http://0x7f000001',
    'http://example.org:8888/',
    'file:///tmp/demo',
  ])
    await assert.rejects(publicFetch(url), /公网/)
})

test('详情改版后校验并保存新的正文规则，后续岗位复用，避免多次调用模型', async () => {
  const list =
    '<li class="item"><a href="/one">管培生</a></li><li class="item"><a href="/two">销售顾问</a></li>'
  const detail =
    '<section class="changed">参与市场活动筹备，维护客户档案，为企业合作伙伴提供咨询服务。</section>'
  let calls = 0
  const fixed = await generic(
    {
      ...source,
      rule: { kind: 'list', item: '.item', detail: '.old' },
      ask: async () => {
        calls++
        return { detail: '.changed' }
      },
    },
    async (url) => ({ url, html: url === source.url ? list : detail }),
  )
  assert.equal(fixed.rule.detail, '.changed')
  assert.equal(fixed.complete, true)
  assert.equal(fixed.jobs.length, 2)
  assert.equal(calls, 1)
})
