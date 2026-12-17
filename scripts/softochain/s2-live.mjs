#!/usr/bin/env node
// S2 live check against a running local dev server (admin on :3000, storefront on :4321, TENANCY_MODE=multi).
// Reads SOFTOCHAIN_SHARED_SECRET from the gitignored root .env (never printed), then: signed health, bad signature,
// create -> activate -> suspend (storefront must show the closed page, 403) -> unsuspend (200) -> TLS ask -> terminate.
//   node scripts/softochain/s2-live.mjs
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
const sfGet=(host)=>new Promise((res,rej)=>{http.get({host:'::1',port:4321,path:'/',headers:{host}},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>res({status:r.statusCode,text:b}))}).on('error',rej)})
const env = readFileSync(process.env.SOFTOSITES_ENV ?? new URL('../../.env', import.meta.url), 'utf8')
const secret = /^SOFTOCHAIN_SHARED_SECRET=(.*)$/m.exec(env)?.[1]?.trim().replace(/^["']|["']$/g,'')
if (!secret) { console.log('no SOFTOCHAIN_SHARED_SECRET in .env'); process.exit(2) }
const APP='http://localhost:3000'
async function call(method, path, body, o={}) {
  const raw = body===undefined ? '' : JSON.stringify(body)
  const ts = String(Math.floor(Date.now()/1000)), nonce = o.nonce ?? randomBytes(16).toString('hex')
  const canon = [ts, nonce, method, path, createHash('sha256').update(raw).digest('hex')].join('\n')
  const sig = createHmac('sha256', o.secret ?? secret).update(canon).digest('hex')
  const h = {'x-sc-timestamp':ts,'x-sc-nonce':nonce,'x-sc-signature':sig,'content-type':'application/json'}
  if (method!=='GET') h['idempotency-key']='live-'+randomBytes(6).toString('hex')
  const r = await fetch(APP+path,{method,headers:h,body:raw||undefined})
  return {status:r.status, body: (await r.text()).slice(0,300)}
}
const n = Math.floor(Date.now()/1000) % 100000 + 200000
console.log('health', JSON.stringify(await call('GET','/api/softochain/health')))
console.log('bad sig', JSON.stringify(await call('GET','/api/softochain/health',undefined,{secret:'wrong-secret-wrong-secret-12345'})))
const c = await call('POST','/api/softochain/shops',{project_no:n,kind:'store',name:'Live Test'})
console.log('create', JSON.stringify(c))
const id = JSON.parse(c.body).shop_id
console.log('activate', JSON.stringify(await call('POST',`/api/softochain/shops/${id}/activate`,{plan:'business',order_id:n})).slice(0,200))
console.log('suspend', JSON.stringify(await call('POST',`/api/softochain/shops/${id}/suspend`,{})).slice(0,160))
const sf = await sfGet(`p${n}.localhost:4321`)
console.log('storefront suspended', sf.status, sf.text.match(/<h2[^>]*>(.*?)<\/h2>/)?.[1])
console.log('unsuspend', JSON.stringify(await call('POST',`/api/softochain/shops/${id}/unsuspend`,{})).slice(0,120))
const sf2 = await sfGet(`p${n}.localhost:4321`)
console.log('storefront active', sf2.status)
console.log('tls ask', (await fetch(`${APP}/api/tls/allowed?domain=p${n}.localhost`)).status, (await fetch(`${APP}/api/tls/allowed?domain=nobody.example.org`)).status)
console.log('terminate', JSON.stringify(await call('POST',`/api/softochain/shops/${id}/terminate`,{})).slice(0,120))
