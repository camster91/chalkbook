import { Hono } from 'hono';
import type { Env } from './env';

const app = new Hono<{ Bindings: Env }>();

app.get('/api/health', (c) => c.json({ ok: true }));

// Anything else is the React single-page app.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
