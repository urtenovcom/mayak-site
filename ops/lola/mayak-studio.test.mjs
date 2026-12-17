import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from './mayak-studio.mjs'

test('Mayak approval endpoint validates before writing and only creates one article', async (t) => {
  const key = 'fixture-token'
  const created = new Map()
  const article = {
    async findUnique({ where }) { return created.get(where.slug) },
    async create({ data }) {
      if (created.has(data.slug)) throw Object.assign(new Error(), {code:'P2002'})
      created.set(data.slug,data)
      return data
    },
  }
  const server = createServer({
    article, digest: createHash('sha256').update(key).digest(),
    coverExists: async (path) => path === '/blog/fixture.webp',
    normalizeSections: (value) => value,
  })
  server.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => server.close())
  const root = 'http://127.0.0.1:' + server.address().port + '/api/admin/v1/studio/'
  const draft = { action:'create', kind:'news', slug:'fixture-mayak', date:'2026-12-17',
    title:'Fixture', summary:'Article preview', body:'First paragraph.\n\nSecond paragraph.',
    cover:'/blog/fixture.webp', alt:'Fixture image' }
  const call = (path, body=draft, bearer=key, headers={}) => fetch(root+path, {
    method:'POST', headers:{authorization:'Bearer '+bearer,'content-type':'application/json',...headers},
    body:JSON.stringify(body),
  })
  assert.equal((await call('apply',draft,'wrong')).status, 401)
  assert.equal((await call('apply',draft,key,{origin:'https://mayak-modul.ru'})).status, 401)
  assert.equal((await call('apply',{...draft,kind:'project'})).status, 422)
  assert.equal((await call('apply',{...draft,cover:'/blog/missing.webp'})).status, 422)
  assert.equal((await call('apply',{...draft,date:'2026-02-31'})).status, 422)
  assert.deepEqual(await (await call('validate')).json(),{path:'/blog/fixture-mayak'})
  assert.equal(created.size,0)
  assert.deepEqual(await (await call('apply')).json(),{path:'/blog/fixture-mayak',version:1})
  assert.equal(created.get(draft.slug).published,true)
  assert.equal(created.get(draft.slug).sections[0].paragraphs.length,2)
  assert.equal((await call('apply')).status,409)
  assert.equal(created.size,1)
})
