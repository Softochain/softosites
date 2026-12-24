// Local stand-in for the storefront theme endpoint (port 4399) so test-site-build / test-chat-edit run without the storefront.
// Use: npx tsx scripts/local-theme-server.ts  and  SITE_BUILD_STOREFRONT_URL=http://127.0.0.1:4399
import http from 'node:http'; import fs from 'node:fs'
const { withSectionLibrary } = await import('@shopnex/storefront-sdk/theme')
const raw = JSON.parse(fs.readFileSync('K:/SS-chat/templates/storefront/themes/ks-bootshop/theme.json','utf8'))
const body = JSON.stringify(withSectionLibrary(raw))
http.createServer((q,r)=>{ if(q.url.startsWith('/shopnex/theme.json')){r.setHeader('content-type','application/json');r.end(body)} else {r.statusCode=404;r.end()} }).listen(4399,'127.0.0.1')
