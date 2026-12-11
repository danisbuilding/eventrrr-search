// gossip/dashboard.html → lib/gossip-page.js, so the Pages Function (and node tests) can import the page as a string.
// Run after editing the page: node tools/build-gossip-page.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const html = readFileSync(new URL('../gossip/dashboard.html', import.meta.url), 'utf8');
writeFileSync(new URL('../lib/gossip-page.js', import.meta.url),
  `// Generated from gossip/dashboard.html by tools/build-gossip-page.mjs. Edit the HTML, then rerun.\nexport const dashHtml = ${JSON.stringify(html)};\n`);
console.log('lib/gossip-page.js', html.length, 'chars');
