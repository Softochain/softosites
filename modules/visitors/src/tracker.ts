// The storefront tracker, served at /api/visitors/t.js and loaded with `defer` from every storefront and landing page.
// No cookies: an anonymous visitor id in localStorage, a session id in sessionStorage (renewed after 30 min idle).
// Hits go out with navigator.sendBeacon (fetch keepalive as fallback) as text/plain JSON, so there is no CORS preflight
// and the page never waits on them. Page HTML stays cacheable: nothing about the visitor is rendered into it.
//
// window.softoTrack(name, value?) records an event (add_to_cart, lead, purchase…; value in the shop currency's minor
// units). Calls made before this script loaded are queued in window.softoTrack.q by the landing-page snippet.
// Short keys of the hit body: see hitBody in request.ts.
import { createHash } from 'node:crypto'

const SOURCE = `(function(w,d){
if(w.__sxT)return;w.__sxT=1;
var n=navigator,L,S,m=d.querySelector('meta[name="shopnex-url"]'),
B=((m&&m.content)||location.origin).replace(/\\/+$/,'')+'/api/visitors/hit',
q=w.softoTrack&&w.softoTrack.q||[];
try{L=w.localStorage;S=w.sessionStorage}catch(e){}
function g(s,k){try{return s.getItem(k)}catch(e){}}
function p(s,k,v){try{s.setItem(k,v)}catch(e){}}
function u(){return Math.random().toString(36).slice(2,12)+Date.now().toString(36)}
var v=g(L,'sx_v');if(!v||v.length<8){v=u();p(L,'sx_v',v)}
function sid(){var x=(g(S,'sx_s')||'').split('.'),t=Date.now();
if(!x[0]||t-(+x[1]||0)>18e5)x[0]=u();p(S,'sx_s',x[0]+'.'+t);return x[0]}
function send(k,e,val){
var o={k:k,u:location.href.slice(0,2000),v:v,s:sid()},c=g(L,'shopnex-cart');
if(k!='ping'){o.r=d.referrer.slice(0,2000);o.t=d.title.slice(0,300);o.w=screen.width+'x'+screen.height;o.l=(n.language||'').slice(0,20)}
if(e){o.e=e;if(val>=0)o.m=Math.round(val)}
if(c&&/^[0-9a-f-]{36}$/i.test(c))o.c=c;
if(n.maxTouchPoints>0)o.h=1;if(n.webdriver)o.d=1;
var b=JSON.stringify(o);
try{if(n.sendBeacon&&n.sendBeacon(B,b))return}catch(x){}
try{fetch(B,{method:'POST',body:b,keepalive:true,credentials:'omit',headers:{'content-type':'text/plain'}})}catch(x){}}
var last;function pv(){if(last==location.href)return;last=location.href;send('pv')}
w.softoTrack=function(e,val){if(typeof e=='string'&&/^[a-z0-9_]{1,40}$/.test(e))send('ev',e,val)};
var h=history.pushState;if(h)history.pushState=function(){h.apply(this,arguments);setTimeout(pv,0)};
w.addEventListener('popstate',pv);
pv();for(var i=0;i<q.length;i++)w.softoTrack.apply(w,q[i]);
setInterval(function(){if(d.visibilityState=='visible')send('ping')},3e4);
})(window,document);`

/** The tracker, with comments and line breaks removed */
export const TRACKER_JS = SOURCE.replace(/\n/g, '')
export const TRACKER_VERSION = createHash('sha256').update(TRACKER_JS).digest('hex').slice(0, 10)
/** Bytes on the wire before compression */
export const TRACKER_BYTES = Buffer.byteLength(TRACKER_JS)
