// Runs before every request. gossip-eventrrr-search.danisbuilding.cc serves only Gossip (behind Cloudflare Access);
// search.eventrrr.com serves the site, the owner's /count switch, and counts every /api answer for Gossip.
import { GOSSIP_HOST, serveGossip, countPage, countRequest } from '../lib/gossip.js';

export async function onRequest({ request, env, next, waitUntil }) {
  const url = new URL(request.url);
  if (url.hostname === GOSSIP_HOST) return serveGossip(request, env);
  if (url.pathname === '/count') return countPage(request);
  const res = await next();
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/hit') {
    waitUntil(countRequest(env, res.status).catch(() => null));
  }
  return res;
}
