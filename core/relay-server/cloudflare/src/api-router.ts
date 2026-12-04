import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './types';
import { app as adminRouter, adminApiKey, jwtSecret, oauthIssuer } from './admin';
import { app as matchmakerRouter } from './version-1/router/matchmaker';
import { app as roomRouter } from './version-1/router/room';

// Everything under /api/v1: the admin and matchmaker routes, which don't
// depend on the room protocol, and version-1's room routes.
const app = new Hono<{ Bindings: Env }>();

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

app.route('/admin', adminRouter);
app.route('/matchmaker', matchmakerRouter);
app.route('/room', roomRouter);

export default app;
