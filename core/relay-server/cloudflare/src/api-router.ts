import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { Env } from './types';
import { app as adminRouter, adminApiKey, jwtSecret, oauthIssuer } from './admin';
import { app as matchmakerRouter } from './version-1/router/matchmaker';
import { app as roomRouter } from './version-1/router/room';
import { pluginManifestCommit, pluginManifestPinSetting, PluginManifestUnavailableError } from './plugin-manifest';
import type { RelayPluginManifest } from '@roster-lock/types';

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
    pluginManifestPinSetting(c.env);
    keysChecked = true;
  }
  await next();
});

// Health check
app.get('/', (c) => {
  return c.json({ status: 'ok', service: 'roster-lock-relay' });
});

// The plugin pin new rooms will get - a match-agent syncs to it before
// joining a queue, so installs don't eat into a room's connect timeouts.
app.get('/plugin-manifest', async (c) => {
  try {
    return c.json({ commit: await pluginManifestCommit(c.env) } satisfies RelayPluginManifest);
  } catch (e) {
    if (e instanceof PluginManifestUnavailableError) return c.json({ error: e.message }, 503);
    throw e;
  }
});

app.route('/admin', adminRouter);
app.route('/matchmaker', matchmakerRouter);
app.route('/room', roomRouter);

export default app;
