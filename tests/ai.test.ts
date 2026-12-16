import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { ask } from '../src/ai/client.js'

test('第三方 Responses 网关接受基址或完整路径，读取 message，跳过非答案内容', async () => {
  const saved = { ...process.env }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { model, input } = JSON.parse(body)
    res.end(JSON.stringify({
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
          model, input, url: req.url, auth: req.headers.authorization,
        }) }] },
      ],
    }))
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    for (const suffix of ['/custom/v1/', '/custom/v1/responses']) {
      Object.assign(process.env, {
        AI_PROVIDER: 'responses', RESPONSES_MODEL: 'deepseek-flash', RESPONSES_API_KEY: 'test',
        RESPONSES_BASE_URL: 'http://127.0.0.1:' + address.port + suffix,
      })
      assert.deepEqual(await ask('测试'), {
        model: 'deepseek-flash', input: '测试', url: '/custom/v1/responses', auth: 'Bearer test',
      })
    }
  } finally {
    server.close()
    process.env = saved
  }
})
