import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer as httpServer } from 'node:http'
import { chmodSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const prefix = '/api/admin/v1/studio/'
const maxRequest = 64 * 1024
const coverPattern = /^\/(?:blog|images)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-][a-z0-9_.-]*\.(?:png|webp|jpe?g)$/i

class Refusal extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function plain(value, maxLength) {
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength ||
      value.trim() !== value || /[<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Refusal(422, 'Invalid text field')
  }
  return value
}

async function payload(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
    throw new Refusal(415, 'Expected JSON')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxRequest) throw new Refusal(413, 'Request is too large')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new Refusal(400, 'Invalid JSON') }
}

async function newArticle(input, coverExists, normalizeSections) {
  if (!input || input.action !== 'create' || input.kind !== 'news')
    throw new Refusal(422, 'Only new blog articles are allowed')
  const slug = plain(input.slug, 160)
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug))
    throw new Refusal(422, 'Invalid article slug')
  const date = plain(input.date, 10)
  const publishedAt = new Date(date + 'T09:00:00+03:00')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+publishedAt) ||
      publishedAt.toISOString().slice(0, 10) !== date)
    throw new Refusal(422, 'Invalid publication date')
  const title = plain(input.title, 250)
  if (input.seoTitle && plain(input.seoTitle, 250) !== title)
    throw new Refusal(422, 'Use the article title as SEO title')
  const image = plain(input.cover, 450)
  if (!coverPattern.test(image) || !await coverExists(image))
    throw new Refusal(422, 'Cover must be an existing public image')
  const excerpt = plain(input.summary, 1500)
  const description = input.seoDescription ? plain(input.seoDescription, 600) : excerpt
  const imageAlt = plain(input.alt, 400)
  if (typeof input.body !== 'string' || input.body.length > 30000)
    throw new Refusal(422, 'Invalid article body')
  const paragraphs = input.body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (!paragraphs.length) throw new Refusal(422, 'Article body is empty')
  paragraphs.forEach((line) => plain(line, 3000))
  const readingMinutes = Math.max(1, Math.ceil(paragraphs.join(' ').split(/\s+/u).length / 180))
  return { slug, title, description, excerpt, image, imageAlt, publishedAt, updatedAt: new Date(),
    readingTime: readingMinutes + ' мин', keywords: [], intro: [],
    sections: normalizeSections([{id:'studio-text',type:'text',paragraphs}]), published:true }
}

const sectionImages = new Map([
  ['/', '/video/hero-poster.webp'],
  ['/catalog', '/renders/cta-office-v2.webp'],
  ['/blog', '/blog/modulnoe-zdanie-proektirovanie-mayak-v3.png'],
  ['/constructor', '/renders/cta-office-v2.webp'],
  ['/dostavka', '/delivery-hero-4k.webp'],
  ['/o-kompanii', '/about-hero-final-4k.webp'],
  ['/kontakty', '/about-hero-final-4k.webp'],
  ['/faq', '/about-production-process-v2.webp'],
])

function sectionSeo(directory, path) {
  const suggested = sectionImages.get(path)
  if (!suggested) throw new Refusal(404, 'Unknown SEO section')
  const file = directory + '/' + (path === '/' ? 'home' : path.slice(1))
  let seoImage = null
  try { seoImage = readFileSync(file, 'utf8').trim() }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const version = createHash('sha256').update(JSON.stringify([path, seoImage])).digest('hex')
  return { file, record: { path, kind:'section', seoImage, version, images:[suggested] } }
}

function applySectionSeo(directory, input) {
  const { file, record } = sectionSeo(directory, input.path)
  if (input.version !== record.version) throw new Refusal(409, 'SEO version changed')
  const image = input.changes?.seoImage
  if (Object.keys(input.changes ?? {}).length !== 1 || !record.images.includes(image))
    throw new Refusal(422, 'Invalid section SEO image')
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, image+'\n', {mode:0o644,flag:'wx'})
    chmodSync(temp, 0o644)
    renameSync(temp, file)
  } finally {
    try { unlinkSync(temp) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return {path:input.path,version:sectionSeo(directory,input.path).record.version}
}

export function createServer({ article, digest, coverExists, normalizeSections, seoDirectory }) {
  return httpServer(async (req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    try {
      const match = /^Bearer ([!-~]{1,256})$/.exec(req.headers.authorization ?? '')
      if (req.headers.origin || !match ||
          !timingSafeEqual(createHash('sha256').update(match[1]).digest(), digest))
        throw new Refusal(401, 'Unauthorized')
      if (req.method === 'GET' && req.url === prefix + 'health') {
        await article.count({ take:1 })
        res.end(JSON.stringify({ok:true}))
        return
      }
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET' && url.pathname === prefix + 'seo' && seoDirectory) {
        const { record } = sectionSeo(seoDirectory, url.searchParams.get('path'))
        if (!await coverExists(record.images[0]))
          throw new Refusal(404, 'Section image unavailable')
        res.end(JSON.stringify(record))
        return
      }
      if (req.method !== 'POST' || ![prefix+'apply', prefix+'validate'].includes(req.url))
        throw new Refusal(404, 'Unknown operation')
      const input = await payload(req)
      if (input?.action === 'seo' && seoDirectory && req.url === prefix + 'apply') {
        const { record } = sectionSeo(seoDirectory, input.path)
        if (!record.images.includes(input.changes?.seoImage) || !await coverExists(input.changes.seoImage))
          throw new Refusal(422, 'Section image unavailable')
        res.end(JSON.stringify(applySectionSeo(seoDirectory, input)))
        return
      }
      const data = await newArticle(input, coverExists, normalizeSections)
      if (await article.findUnique({where:{slug:data.slug},select:{id:true}}))
        throw new Refusal(409, 'Article slug is already in use')
      const path = '/blog/' + data.slug
      if (req.url === prefix + 'apply') {
        await article.create({data,select:{id:true}})
        res.end(JSON.stringify({path,version:1}))
      } else {
        res.end(JSON.stringify({path}))
      }
    } catch (error) {
      res.statusCode = error.code === 'P2002' ? 409 : error instanceof Refusal ? error.status : 500
      if (res.statusCode === 500) console.error('Mayak publication failed:', error.code ?? error.name)
      res.end(JSON.stringify({error:error instanceof Refusal ? error.message :
        res.statusCode === 409 ? 'Article slug is already in use' : 'Publication failed'}))
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const digest = Buffer.from(process.env.MAYAK_STUDIO_SHA256 ?? '', 'hex')
  if (digest.length !== 32) throw new Error('Missing publication credential hash')
  const {prisma} = await import('/var/www/mayak-api/current/app/prisma.js')
  const {normalizeSections} = await import('/var/www/mayak-api/current/app/article/article-blocks.js')
  const publicDir = await realpath('/var/www/mayak/current/public')
  async function coverExists(path) {
    try {
      const file = await realpath(publicDir + path)
      return file.startsWith(publicDir + '/') && (await stat(file)).isFile()
    } catch (error) {
      if (['ENOENT','ENOTDIR'].includes(error.code)) return false
      throw error
    }
  }
  createServer({article:prisma.article,digest,coverExists,normalizeSections,seoDirectory:'/var/lib/mayak/studio-seo'}).listen(17893,'127.0.0.1')
}
