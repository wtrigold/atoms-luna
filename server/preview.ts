import type { Files } from '../shared/types.ts';
import { getStorage } from './db.ts';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  webmanifest: 'application/manifest+json',
};

// Generated apps run on an opaque origin (iframe sandbox / CSP sandbox), so they
// cannot read this site's cookies or call its API as the visitor.
const SANDBOX = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock';

/**
 * Serve one file of a generated app. HTML documents get two scripts injected:
 * - a localStorage shim backed by /api/storage (opaque origins have no storage),
 *   so app data persists on the server;
 * - (preview only) an error probe that reports runtime errors to the editor.
 */
export function serveAppFile(opts: {
  files: Files;
  path: string;
  storageScope: string;
  probe: boolean;
}): Response {
  let path = decodeURIComponent(opts.path || '').replace(/^\/+/, '');
  if (!path || path.endsWith('/')) path += 'index.html';
  let content = opts.files[path];
  if (content === undefined && !path.includes('.')) content = opts.files[(path = `${path}/index.html`)];
  if (content === undefined && !/\.\w+$/.test(path)) content = opts.files[(path = 'index.html')]; // SPA fallback
  if (content === undefined) return new Response('Not found', { status: 404 });

  const ext = path.split('.').pop()!.toLowerCase();
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': SANDBOX,
    'X-Content-Type-Options': 'nosniff',
    // Opaque-origin documents fetch module scripts / JSON in CORS mode.
    'Access-Control-Allow-Origin': '*',
  };
  if (ext === 'html') content = injectRuntime(content, opts.storageScope, opts.probe);
  return new Response(content, { headers });
}

function injectRuntime(html: string, scope: string, probe: boolean): string {
  const initial = JSON.stringify(getStorage(scope)).replace(/</g, '\\u003c');
  const tag = `<script data-atoms-runtime>${storageShim(JSON.stringify(scope), initial)}${probe ? PROBE : ''}</script>`;
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  return tag + html;
}

function storageShim(scope: string, initial: string): string {
  return `(function(){
var scope=${scope},data=${initial},timer=null,endpoint=location.protocol+'//'+location.host+'/api/storage/'+encodeURIComponent(scope);
function flush(){timer=null;try{fetch(endpoint,{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'text/plain'},keepalive:true}).catch(function(){})}catch(e){}}
function schedule(){if(timer)clearTimeout(timer);timer=setTimeout(flush,250)}
function make(persist){var d=persist?data:{};var api={
getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},
setItem:function(k,v){d[String(k)]=String(v);if(persist)schedule()},
removeItem:function(k){delete d[String(k)];if(persist)schedule()},
clear:function(){for(var k in d)delete d[k];if(persist)schedule()},
key:function(i){var ks=Object.keys(d);return i<ks.length?ks[i]:null},
get length(){return Object.keys(d).length}};
return new Proxy(api,{get:function(t,p){if(p in t)return t[p];if(typeof p==='string'&&Object.prototype.hasOwnProperty.call(d,p))return d[p];return undefined},
set:function(t,p,v){t.setItem(p,v);return true},deleteProperty:function(t,p){t.removeItem(p);return true},
has:function(t,p){return p in t||Object.prototype.hasOwnProperty.call(d,p)},ownKeys:function(){return Object.keys(d)},
getOwnPropertyDescriptor:function(t,p){if(Object.prototype.hasOwnProperty.call(d,p))return{value:d[p],enumerable:true,configurable:true,writable:true}}})}
var ok=false;try{ok=!!window.localStorage}catch(e){}
if(!ok){try{Object.defineProperty(window,'localStorage',{value:make(true),configurable:true})}catch(e){}
try{Object.defineProperty(window,'sessionStorage',{value:make(false),configurable:true})}catch(e){}}
addEventListener('pagehide',function(){if(timer){clearTimeout(timer);flush()}});
})();`;
}

const PROBE = `(function(){
function send(kind,message,stack){try{parent.postMessage({__atoms:1,type:'error',kind:kind,message:String(message).slice(0,500),stack:String(stack||'').slice(0,1200)},'*')}catch(e){}}
addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&(t.src||t.href)){send('resource','资源加载失败: '+(t.src||t.href))}else{send('runtime',e.message||'Script error',e.error&&e.error.stack)}},true);
addEventListener('unhandledrejection',function(e){var r=e.reason;send('promise','Unhandled rejection: '+(r&&r.message||r),r&&r.stack)});
var ce=console.error;console.error=function(){try{send('console',[].map.call(arguments,function(a){return a&&a.stack?a.message:typeof a==='object'?JSON.stringify(a):String(a)}).join(' '))}catch(e){}return ce.apply(console,arguments)};
addEventListener('DOMContentLoaded',function(){try{parent.postMessage({__atoms:1,type:'ready'},'*')}catch(e){}});
})();`;
