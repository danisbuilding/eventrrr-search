// POST /api/hit: the Gossip beacon (public/g.js). Always 204; never slows or breaks a page.
import { recordHit } from '../../lib/gossip.js';
import { allowed } from '../../lib/http.js';

export async function onRequestPost({ request, env, waitUntil }) {
  if (await allowed(request, env, { perMinute: 60, scope: 'hit' })) {
    let body = null;
    try { body = await request.json(); } catch { /* ignore */ }
    if (body) waitUntil(recordHit(env.GOSSIP_DB, request, body).catch((e) => console.error('gossip hit', e.message)));
  }
  return new Response(null, { status: 204 });
}
