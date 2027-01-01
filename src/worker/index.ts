import { Hono } from 'hono'
import { resolveSite } from '../shared/site.ts'

export { Room } from './room/index.ts'

const app = new Hono<{ Bindings: Env }>()

app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

app.get('/api/site', (c) => {
  const site = resolveSite(new URL(c.req.url).hostname, c.env.BASE_DOMAIN)
  return c.json(site, site.kind === 'none'
    ? 404
    : 200)
})

app.all('/api/*', c => c.json({ error: 'not_found' }, 404))

export default app
