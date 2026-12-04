import { Hono } from 'hono';
import apiRouter from './api-router';
import { Env } from './types';
import { Room } from './version-1/durable-objects/Room';

export { Room };

const app = new Hono<{ Bindings: Env }>();

app.route('/api/v1', apiRouter);

// Serve static assets (React client) for all non-API routes
app.all('*', async (c) => {
  return c.env.CLIENT_ASSETS.fetch(c.req.raw);
});

export default app;
