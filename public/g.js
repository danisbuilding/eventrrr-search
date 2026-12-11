// Gossip beacon: one count per page load (page kind and referring site, never the address or what was searched),
// sign-in opens, and Core Web Vitals. Skipped in test mode (?test=1) and on browsers switched off at /count.
(function () {
  try { if (/(?:^|;\s*)es_uncounted=1/.test(document.cookie) || sessionStorage.getItem('search.test') === '1' || /[?&]test(=|&|$)/.test(location.search)) return; } catch (e) {}
  var p = location.pathname, K = /^\/(terms|privacy|cookies)/.test(p) ? 'legal' : p === '/' || p === '/index.html' ? (location.search.length > 1 ? 'results' : 'home') : 'other';
  function hit(d) { try { var b = JSON.stringify(d); if (!(navigator.sendBeacon && navigator.sendBeacon('/api/hit', new Blob([b], { type: 'application/json' })))) fetch('/api/hit', { method: 'POST', body: b, keepalive: true }).catch(function () {}); } catch (e) {} }
  var r = ''; try { if (document.referrer && new URL(document.referrer).host !== location.host) r = document.referrer; } catch (e) {}
  hit({ t: 'view', k: K, r: r });
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#signin-btn')) hit({ t: 'act', k: 'signin_opened' }); }, true);
  if (typeof PerformanceObserver === 'undefined') return;
  var v = { lcp: null, cls: 0, inp: null }, sent = false;
  function w(t, f, o) { try { new PerformanceObserver(function (l) { l.getEntries().forEach(f); }).observe(Object.assign({ type: t, buffered: true }, o || {})); } catch (e) {} }
  w('largest-contentful-paint', function (e) { v.lcp = e.startTime; });
  w('layout-shift', function (e) { if (!e.hadRecentInput) v.cls += e.value; });
  w('event', function (e) { if (e.interactionId) v.inp = Math.max(v.inp || 0, e.duration); }, { durationThreshold: 16 });
  addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'hidden' || sent || v.lcp == null) return;
    sent = true;
    hit({ t: 'vitals', k: K, lcp: Math.round(v.lcp), cls: Math.round(v.cls * 1000) / 1000, inp: v.inp == null ? undefined : Math.round(v.inp) });
  });
})();
