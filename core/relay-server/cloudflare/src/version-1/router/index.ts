import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { Env } from '../../types';
import { Room } from '../durable-objects/Room';

export { Room };

const app = new Hono<{ Bindings: Env }>();

// Middleware
app.use('*', cors());

// Workers have no startup hook that can see env, so check keys on the first
// request each isolate serves - before routing, so a bad JWT_SECRET in
// production fails every route, not only the admin ones that use it. A
// failed check isn't remembered, so it fails every request until fixed.
// With OAUTH_ISSUER set only the issuer is checked - JWT_SECRET is unused.
let keysChecked = false;
app.use('*', async (c, next) => {
  if (!keysChecked) {
    if (!oauthIssuer(c.env)) jwtSecret(c.env);
    adminApiKey(c.env);
    keysChecked = true;
  }
  await next();
});

// Health check
app.get('/', (c) => {
  return c.json({ status: 'ok', service: 'roster-lock-relay' });
});

// ============= Admin Routes =============
import { app as adminRouter, adminApiKey, jwtSecret, oauthIssuer } from '../../admin';
app.route('/admin', adminRouter);

// ============= Matchmaker Routes =============
import { app as matchmakerRouter } from './matchmaker';
app.route('/matchmaker', matchmakerRouter);

// ============= Room Routes =============
import { app as roomRouter } from './room';
app.route('/room', roomRouter);

export default app;