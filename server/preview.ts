import type { Files } from '../shared/types.ts';
import { getStorage } from './db.ts';

export const MIME: Record<string, string> = {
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
})();
(function(){
var on=false,box=null,tip=null;
function ui(){if(box)return;box=document.createElement('div');tip=document.createElement('div');
box.setAttribute('data-atoms-ui','');tip.setAttribute('data-atoms-ui','');
box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c3aed;background:rgba(124,58,237,.08);border-radius:4px;display:none';
tip.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;background:#7c3aed;color:#fff;font:11px/18px ui-monospace,Menlo,monospace;padding:0 6px;border-radius:4px;display:none;white-space:nowrap';
document.documentElement.appendChild(box);document.documentElement.appendChild(tip)}
function label(el){var s=el.tagName.toLowerCase();if(el.id)return s+'#'+el.id;var c=[].slice.call(el.classList,0,2);return c.length?s+'.'+c.join('.'):s}
function path(el){var parts=[];while(el&&el.nodeType===1&&el!==document.body&&el!==document.documentElement&&parts.length<6){var p=el.tagName.toLowerCase();
if(el.id){parts.unshift(p+'#'+el.id);break}var par=el.parentElement;if(par){var same=[].filter.call(par.children,function(c){return c.tagName===el.tagName});if(same.length>1)p+=':nth-of-type('+(same.indexOf(el)+1)+')'}
parts.unshift(p);el=par}return parts.join(' > ')}
function pick(e){var t=e.target;return t&&t.nodeType===1&&!t.hasAttribute('data-atoms-ui')?t:null}
function show(el){ui();var r=el.getBoundingClientRect();box.style.display=tip.style.display='block';
box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';
tip.textContent=label(el);tip.style.left=Math.max(0,r.left)+'px';tip.style.top=(r.top>20?r.top-20:r.bottom+2)+'px'}
function hide(){if(box){box.style.display=tip.style.display='none'}}
function move(e){var t=pick(e);if(t)show(t)}
function block(e){e.preventDefault();e.stopPropagation()}
function click(e){var t=pick(e);if(!t)return;block(e);set(false);var h=t.outerHTML;
parent.postMessage({__atoms:1,type:'selected',element:{selector:path(t),label:label(t),text:(t.innerText||t.textContent||'').trim().replace(/\s+/g,' ').slice(0,200),html:h.length>1000?h.slice(0,1000)+'…':h}},'*')}
function key(e){if(e.key==='Escape'){block(e);set(false);parent.postMessage({__atoms:1,type:'select-cancel'},'*')}}
function set(v){if(v===on)return;on=v;var f=v?'addEventListener':'removeEventListener';
window[f]('mousemove',move,true);window[f]('click',click,true);window[f]('keydown',key,true);
['mousedown','mouseup','pointerdown','pointerup','submit','dblclick'].forEach(function(n){window[f](n,block,true)});
document.documentElement.style.cursor=v?'crosshair':'';if(!v)hide()}
addEventListener('message',function(e){var d=e.data;if(e.source===parent&&d&&d.__atoms&&d.type==='select-mode')set(!!d.on)});
})();`;
