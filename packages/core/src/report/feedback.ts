import type { ReportBundle } from '../schema/index.js';
import {
  MAX_REPORT_FEEDBACK_MESSAGE,
  MAX_REPORT_FEEDBACK_TARGETS,
  REPORT_FEEDBACK_PATH,
} from '../schema/index.js';
import type { Feedback } from './assets.js';
import { html, icon, Markup, REPO_URL, type Value } from './markup.js';

/*
 * The Feedback button of the report and the walkthrough, in the menu bar: what a person thinks of
 * the report, sent to screw-bugs Cloud (`ReportFeedback`, `schema/feedback.ts`), with the parts of
 * the page they point at, as Cloud's own Feedback button does on its pages. A popover to write in;
 * "Point at something" picks what is clicked next (the page still scrolls, and the click does
 * nothing else), up to `MAX_REPORT_FEEDBACK_TARGETS`, each outlined and numbered while the popover
 * or the picker is up. The draft (the message and the picks, each saying which page it is on)
 * stays in the browser's `localStorage` under the run's job ID, where the browser allows, so it
 * follows the person between the report and the walkthrough; it is cleared when sent or with Clear.
 * Nothing is sent before Send, and only text. A local page names neither its address, folder,
 * host nor job ID: they are taken out of a pick's text, label and HTML, and an ID or attribute that
 * holds one never names a part in its selector. It sends no `Referer`; the browser's own `Origin` header
 * (scheme, host and port) cannot be left out of a cross-site post. Touch taps pick too: the
 * picker swallows the pointer and mouse events around the click, never `touchend`, which would
 * stop the click. A send that ends either way reads the stored draft again, so another tab's
 * edits made meanwhile stay, unless this tab's own draft could not be stored (storage full or
 * blocked), which it then keeps. A page Cloud hosts with `RenderOptions.metadata` tells, for each
 * pick, which case, step, screenshot, issue or moment of the video it is (`metaAttributes`), and
 * with `credentials` sends its cookies too. The button shows only once the script runs
 * (`FEEDBACK_JS`, part of `PLAYER_JS`).
 */

/** The attribute every part of the Feedback UI carries: never picked, never outlined. */
const UI = new Markup('data-fb-ui');

/**
 * The metadata a part of a hosted page carries, as `data-fb-<name>` attributes (none on a page
 * without `RenderOptions.metadata`, so a local page is as before). Values are escaped.
 */
export const metaAttributes = (
  meta: boolean,
  parts: Readonly<Record<string, string | number | undefined>>,
): Value => {
  if (!meta) return '';
  return Object.entries(parts).flatMap(([name, value]) =>
    value === undefined ? [] : [html` data-fb-${new Markup(name)}="${String(value)}"`],
  );
};

/** The menu bar's Feedback button; hidden until the page's script shows it. */
export const feedbackButton = html`<button
  type="button"
  class="fb-open"
  id="fb-open"
  aria-haspopup="dialog"
  aria-expanded="false"
  aria-controls="fb"
  ${UI}
  hidden
>
  ${icon('message-square', { size: 16 })}<span class="fb-word">Feedback</span>
</button>`;

/** Where the local pages' Feedback link goes (`RenderOptions.feedback: 'issues'`). */
export const ISSUES_URL = `${REPO_URL}/issues`;

/**
 * The local pages' Feedback button: a plain link to the project's GitHub issues in a new tab, shown
 * without script, with no popover and no connection anywhere.
 */
export const feedbackLink = html`<a
  class="fb-open"
  href="${ISSUES_URL}"
  target="_blank"
  rel="noopener noreferrer"
  aria-label="Feedback on GitHub issues"
  >${icon('message-square', { size: 16 })}<span class="fb-word">Feedback</span></a
>`;

/**
 * The popover, the picker's bar and its outline. `kind` is the page; its data says where to send
 * and how. The note says what goes out, which differs between a local page and a hosted one.
 */
export const feedbackMarkup = (
  feedback: Feedback,
  bundle: ReportBundle,
  kind: 'report' | 'walkthrough',
  hosted: boolean,
) => {
  const version = bundle.generator?.version;
  return html`<div
      class="fb"
      id="fb"
      role="dialog"
      aria-labelledby="fb-title"
      data-origin="${feedback.origin}"
      data-path="${REPORT_FEEDBACK_PATH}"
      data-kind="${kind}"
      data-job="${bundle.jobId}"
      data-max="${String(MAX_REPORT_FEEDBACK_TARGETS)}"
      ${version === undefined ? '' : html`data-version="${version}"`}
      ${hosted ? new Markup('data-hosted') : ''}
      ${feedback.credentials ? new Markup('data-credentials') : ''}
      ${UI}
      hidden
    >
      <div class="fb-head">
        <div>
          <h2 id="fb-title">Feedback</h2>
          <p class="fb-intro">
            What works in this ${kind}, what doesn't, what you'd like. Point at things to show what
            you mean.
          </p>
        </div>
        <button type="button" class="fb-x" aria-label="Close">${icon('x', { size: 16 })}</button>
      </div>
      <div class="fb-form">
        <textarea
          class="fb-msg"
          rows="4"
          maxlength="${String(MAX_REPORT_FEEDBACK_MESSAGE)}"
          aria-label="Your feedback"
          placeholder="This part of the report is confusing because…"
        ></textarea>
        <ul class="fb-picks" aria-label="What you pointed at" hidden></ul>
        <p class="fb-err" role="alert" hidden></p>
        <div class="fb-row">
          <button type="button" class="fb-b fb-pick">
            ${icon('crosshair', { size: 14 })}Point at something
          </button>
          <span class="fb-end">
            <button type="button" class="fb-b fb-clear">Clear</button>
            <button type="button" class="fb-b fb-send">Send</button>
          </span>
        </div>
        <p class="fb-note">
          ${
            hosted
              ? 'Goes to Screw Bugs Cloud: your message, this page’s address, and the text of what you point at. No screenshots.'
              : 'Goes to Screw Bugs Cloud: your message and the text of what you point at, nothing else from this report. No screenshots.'
          }
        </p>
      </div>
      <div class="fb-done" hidden>
        <p class="fb-thanks">Thanks! We got it, and we read every one.</p>
        <div class="fb-row end">
          <button type="button" class="fb-b fb-more">Send more</button>
          <button type="button" class="fb-b fb-send fb-ok">Done</button>
        </div>
      </div>
    </div>
    <div class="fb-bar" id="fb-bar" role="status" ${UI} hidden>
      ${icon('crosshair', { size: 16 })}<span>Click the part you mean. Scroll if you need to.</span
      ><button type="button" class="fb-b fb-cancel">Cancel</button>
    </div>
    <div class="fb-lines" id="fb-lines" aria-hidden="true" ${UI}></div>`;
};

/** The menu bar's Feedback button, as a button or a link (`feedbackLink`). */
const feedbackButtonStyles = /* css */ `
.menubar .fb-open { display: inline-flex; align-items: center; gap: 6px; flex: none; height: 32px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--l-text, var(--text)); font: 500 12px/16px var(--sans); letter-spacing: -0.02em; cursor: pointer; }
.menubar .fb-open:hover { background: var(--subtle-hover); }
.menubar .fb-open:focus-visible { outline: none; box-shadow: var(--focus); }
.menubar .fb-open[aria-expanded="true"] { background: var(--subtle); }
.menubar .fb-open .icon { width: 16px; height: 16px; }
@media (max-width: 639px) {
  .menubar .fb-open { width: 32px; padding: 0; justify-content: center; }
  .menubar .fb-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
}
`;

/**
 * The Feedback link's styles: the button's, over the bar's own for its links (as the account
 * button's, `accountStyles`, by the same `:not(.share-btn)` weight).
 */
export const feedbackLinkStyles =
  feedbackButtonStyles +
  /* css */ `.menubar .ends a.fb-open:not(.share-btn) { box-sizing: border-box; color: var(--l-text, var(--text)); font: 500 12px/16px var(--sans); letter-spacing: -0.02em; text-decoration: none; }
.menubar .ends a.fb-open:not(.share-btn):hover { color: var(--l-text, var(--text)); }
@media (max-width: 639px) {
  .menubar .ends a.fb-open:not(.share-btn) { width: 32px; height: 32px; border-radius: 999px; }
}
@media print { .fb-open { display: none !important; } }
`;

export const feedbackStyles =
  feedbackButtonStyles +
  /* css */ `.fb { position: fixed; top: 64px; right: 12px; z-index: 1000; display: grid; gap: 12px; width: min(calc(100vw - 24px), 360px); box-sizing: border-box; padding: 16px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); color: var(--text); box-shadow: var(--shadow); font: var(--t-small); }
@media (min-width: 768px) { .fb { top: 80px; right: 32px; } }
.fb[hidden], .fb-bar[hidden], .fb [hidden] { display: none; }
.fb-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.fb-head h2 { margin: 0 0 4px; font: var(--t-heading-sm); }
.fb-intro, .fb-note { margin: 0; color: var(--muted); }
.fb-form, .fb-done { display: grid; gap: 12px; }
.fb-msg { box-sizing: border-box; width: 100%; min-height: 96px; resize: vertical; padding: 8px 12px; border: 1px solid var(--input); border-radius: 10px; background: var(--bg); color: var(--text); font: var(--t-body-tight); }
.fb-msg:focus-visible, .fb-b:focus-visible, .fb-x:focus-visible, .fb-chip button:focus-visible { outline: none; box-shadow: var(--focus); }
.fb-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.fb-row.end { justify-content: flex-end; }
.fb-end { display: flex; gap: 4px; }
.fb-b, .fb-x { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 28px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--text); font: var(--t-small-strong); cursor: pointer; }
.fb-x { width: 28px; padding: 0; border-color: transparent; }
.fb-b:hover, .fb-x:hover { background: var(--subtle-hover); }
.fb-b:disabled { opacity: .5; cursor: default; }
.fb-clear { border-color: transparent; }
.fb-send { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.fb-send:hover { background: var(--accent); filter: brightness(.95); }
.fb-err { margin: 0; color: var(--fail-text); }
.fb-thanks { margin: 0; padding: 8px 12px; border-radius: 10px; background: var(--accent-subtle); color: var(--text); }
.fb-picks { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.fb-chip { display: flex; align-items: center; gap: 2px; max-width: 100%; padding: 2px 2px 2px 4px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg-2); }
.fb-chip button { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 0 4px; border: 0; border-radius: 999px; background: none; color: inherit; font: var(--t-small); cursor: pointer; }
.fb-chip .fb-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fb-chip .fb-where { flex: none; color: var(--muted); }
.fb-chip .fb-rm { flex: none; width: 20px; height: 20px; justify-content: center; padding: 0; }
.fb-chip .fb-rm .icon { width: 12px; height: 12px; }
.fb-n, .fb-line span { display: inline-grid; place-items: center; flex: none; width: 16px; height: 16px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font: var(--t-mono-strong); }
.fb-bar { position: fixed; left: 50%; bottom: 16px; z-index: 1001; display: flex; align-items: center; gap: 12px; width: min(calc(100vw - 32px), 460px); box-sizing: border-box; padding: 6px 6px 6px 16px; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--text); box-shadow: var(--shadow); font: var(--t-small); transform: translateX(-50%); animation: fb-rise .3s var(--ease-out); }
.fb-bar span { flex: 1; min-width: 0; }
.fb-bar .icon { flex: none; width: 16px; height: 16px; color: var(--muted); }
@keyframes fb-rise { from { opacity: 0; transform: translate(-50%, 12px); } }
.fb-picking, .fb-picking * { cursor: crosshair !important; }
.fb-line { position: fixed; z-index: 999; box-sizing: border-box; border: 2px solid var(--accent); border-radius: 3px; background: color-mix(in srgb, var(--accent) 6%, transparent); pointer-events: none; }
.fb-line.strong { background: color-mix(in srgb, var(--accent) 18%, transparent); }
.fb-line span { position: absolute; top: -10px; left: -10px; width: 20px; height: 20px; }
.fs:is(:fullscreen, .focus) :is(.fb, .fb-bar, .fb-lines) { display: none !important; }
@media print { .fb-open, .fb, .fb-bar, .fb-lines { display: none !important; } }
`;

/**
 * The Feedback button's script, `feedback()`, which `chrome()` calls on both pages (see the top of
 * this file). Part of `PLAYER_JS` (`d`, `r`, `still`, `clock`). It runs only where the page has the
 * button and the browser has `fetch` and `CSS.escape`. Plain ES2020, without backslashes, for the
 * pages' scripts to include as they are written here.
 */
export const FEEDBACK_JS = `const feedback=()=>{
  const root=d.getElementById('fb'),btn=d.getElementById('fb-open');if(!root||!btn||!window.fetch||!window.CSS||!CSS.escape)return;
  const q=s=>root.querySelector(s),ds=root.dataset,kind=ds.kind,MAX=Number(ds.max)||10,KEY='screw-bugs-feedback:'+ds.job;
  const msg=q('.fb-msg'),list=q('.fb-picks'),err=q('.fb-err'),form=q('.fb-form'),done=q('.fb-done'),sendB=q('.fb-form .fb-send'),clearB=q('.fb-clear'),pickB=q('.fb-pick');
  const bar=d.getElementById('fb-bar'),lines=d.getElementById('fb-lines');
  const WS=new RegExp('['+String.fromCharCode(32,9,10,11,12,13,160)+']+','g');
  const sq=(t,n)=>{t=String(t||'').replace(WS,' ').trim();return t.length>n?t.slice(0,n-1)+String.fromCharCode(8230):t};
  const ours=e=>e instanceof Element&&!!e.closest('[data-fb-ui]');
  let picks=[],picking=false,sending=false,hover=null,focus=null,fr=0;
  const load=()=>{try{const v=JSON.parse(localStorage.getItem(KEY)||'null');msg.value=v&&typeof v.m==='string'?v.m:'';picks=v&&Array.isArray(v.p)?v.p.filter(p=>p&&p.t&&typeof p.t.selector==='string'&&typeof p.id==='string'&&(p.k==='report'||p.k==='walkthrough')).slice(0,MAX):[]}catch(e){}};
  let synced=true;
  const save=()=>{try{if(msg.value===''&&picks.length===0)localStorage.removeItem(KEY);else localStorage.setItem(KEY,JSON.stringify({m:msg.value,p:picks}));synced=true}catch(e){synced=false}};
  const elOf=p=>{if(p.k!==kind)return null;try{return d.querySelector(p.t.selector)}catch(e){return null}};
  const stable=id=>id!==''&&id.indexOf(':')<0&&!/[0-9]{6,}/.test(id)&&hide(id)===id;
  const unique=(s,el)=>{try{const f=d.querySelectorAll(s);return f.length===1&&f[0]===el}catch(e){return false}};
  const selectorOf=el=>{
    if(stable(el.id)&&unique('#'+CSS.escape(el.id),el))return '#'+CSS.escape(el.id);
    const parts=[];let n=el;
    while(n&&n!==r){
      let part=n.tagName.toLowerCase();
      if(n!==el&&stable(n.id)){const s=['#'+CSS.escape(n.id)].concat(parts).join(' > ');if(unique(s,el))return s}
      const named=['data-id','data-case','aria-label','name'].find(a=>{const v=n.getAttribute(a);return v!==null&&v!==''&&v.length<=80&&hide(v)===v});
      if(named)part+='['+named+'="'+CSS.escape(n.getAttribute(named))+'"]';
      const pa=n.parentElement;
      if(pa){const kin=[...pa.children].filter(c=>c.tagName===n.tagName);if(kin.length>1)part+=':nth-of-type('+(kin.indexOf(n)+1)+')'}
      parts.unshift(part);const s=parts.join(' > ');if(unique(s,el))return s;
      n=pa;
    }
    return parts.join(' > ');
  };
  const here=location.href.split('#')[0].split('?')[0],dir=here.slice(0,here.lastIndexOf('/')+1);
  const hide=t=>{t=String(t||'');if(ds.hosted!==undefined)return t;for(const x of [here,dir,location.host,location.hostname,ds.job])if(x)t=t.split(x).join('');return t};
  const labelOf=el=>{for(const a of ['aria-label','title','alt']){const v=el.getAttribute(a);if(v&&v.trim())return sq(hide(v),300)}return ''};
  const htmlOf=el=>{const c=el.cloneNode(true);c.querySelectorAll('textarea,input').forEach(f=>{f.removeAttribute('value');f.textContent=''});[c,...c.querySelectorAll('a.share-btn')].forEach(a=>{if(a.matches('a.share-btn'))a.removeAttribute('href')});const h=hide(c.outerHTML);if(h.length<=1500)return h;const o=h.slice(0,h.indexOf('>')+1);return (o.length>1400?o.slice(0,1400)+'>':o)+String.fromCharCode(8230)+'</'+el.tagName.toLowerCase()+'>'};
  const partOf=el=>{
    const p={};
    for(let n=el;n&&n!==r;n=n.parentElement){const x=n.dataset;if(!x)continue;for(const k of ['case','step','shot','issue'])if(p[k]===undefined&&x['fb'+k[0].toUpperCase()+k.slice(1)]!==undefined)p[k]=x['fb'+k[0].toUpperCase()+k.slice(1)]}
    const pl=el.closest('[data-fb-player]'),v=pl&&pl.querySelector('video');
    if(v&&isFinite(v.currentTime)){p.time=Math.round(v.currentTime*1000)/1000;if(v.dataset.session)p.session=v.dataset.session}
    return Object.keys(p).length>0?p:undefined;
  };
  const describe=el=>{
    const b=el.getBoundingClientRect(),t={page:kind,selector:hide(selectorOf(el)).slice(0,1000),tag:el.tagName.toLowerCase().slice(0,40),text:sq(hide(el instanceof HTMLElement?el.innerText:el.textContent),300),label:labelOf(el),html:htmlOf(el).slice(0,2000),rect:{x:Math.round(b.left+scrollX),y:Math.round(b.top+scrollY),width:Math.round(b.width),height:Math.round(b.height)}};
    const p=partOf(el);if(p)t.part=p;return t;
  };
  const nameOf=t=>{const n=t.label||t.text;return n?t.tag+' '+String.fromCharCode(8220)+sq(n,40)+String.fromCharCode(8221):'<'+t.tag+'>'};
  const box=(el,label,strong)=>{if(!el.isConnected)return null;const b=el.getBoundingClientRect();if(b.width===0&&b.height===0)return null;const o=d.createElement('div');o.className='fb-line'+(strong?' strong':'');o.style.cssText='top:'+(b.top-2)+'px;left:'+(b.left-2)+'px;width:'+(b.width+4)+'px;height:'+(b.height+4)+'px';if(label){const s=d.createElement('span');s.textContent=label;o.appendChild(s)}return o};
  const paint=()=>{fr=0;const on=!root.hidden||picking,out=[];if(on)picks.forEach((p,i)=>{const e=elOf(p),o=e&&box(e,String(i+1),p.id===focus);if(o)out.push(o)});if(picking&&hover){const o=box(hover,'',true);if(o)out.push(o)}lines.replaceChildren(...out)};
  const repaint=()=>{if(!fr)fr=requestAnimationFrame(paint)};
  const live=()=>{if(!root.hidden||picking||lines.firstChild)repaint()};
  addEventListener('scroll',live,{capture:true,passive:true});addEventListener('resize',live);
  const other={report:'on the report',walkthrough:'on the walkthrough'};
  const icon=n=>{const t=d.createElement('template');t.innerHTML=n;return t.content.firstChild};
  const xIcon=q('.fb-x svg').outerHTML;
  const show=()=>{
    list.replaceChildren(...picks.map((p,i)=>{
      const li=d.createElement('li');li.className='fb-chip';
      const go=d.createElement('button');go.type='button';const n=d.createElement('span');n.className='fb-n';n.textContent=String(i+1);const nm=d.createElement('span');nm.className='fb-name';nm.textContent=nameOf(p.t);go.append(n,nm);
      if(p.k!==kind){const w=d.createElement('span');w.className='fb-where';w.textContent=other[p.k]||'';go.appendChild(w);go.title='Pointed at '+(other[p.k]||'on another page')}else go.title='Show it';
      const hi=v=>{focus=v?p.id:null;repaint()};go.addEventListener('mouseenter',()=>hi(true));go.addEventListener('mouseleave',()=>hi(false));go.addEventListener('focus',()=>hi(true));go.addEventListener('blur',()=>hi(false));
      go.addEventListener('click',()=>{const e=elOf(p);if(e)e.scrollIntoView({block:'center',behavior:still()?'auto':'smooth'})});
      const rm=d.createElement('button');rm.type='button';rm.className='fb-b fb-rm';rm.setAttribute('aria-label','Remove '+nameOf(p.t));rm.appendChild(icon(xIcon));rm.disabled=sending;
      rm.addEventListener('click',()=>{picks=picks.filter(x=>x.id!==p.id);focus=null;save();show();msg.focus()});
      li.append(go,rm);return li;
    }));
    list.hidden=picks.length===0;
    pickB.disabled=sending||picks.length>=MAX;pickB.title=picks.length>=MAX?'Up to '+MAX+' things':'';
    sendB.disabled=sending||msg.value.trim()==='';clearB.disabled=sending||(msg.value===''&&picks.length===0);
    sendB.textContent=sending?'Sending'+String.fromCharCode(8230):'Send';msg.readOnly=sending;
    btn.classList.toggle('draft',root.hidden&&(msg.value!==''||picks.length>0));
    repaint();
  };
  const open=()=>{root.hidden=false;btn.setAttribute('aria-expanded','true');show();if(done.hidden)msg.focus();else q('.fb-ok').focus()};
  const close=()=>{root.hidden=true;btn.setAttribute('aria-expanded','false');show();btn.focus()};
  const swallow=e=>{if(ours(e.target))return;e.preventDefault();e.stopPropagation();e.stopImmediatePropagation()};
  const at=(x,y)=>{for(const e of d.elementsFromPoint(x,y)){if(ours(e))continue;return e===r||e===d.body?null:e}return null};
  const SW=['pointerdown','pointerup','mousedown','mouseup','dblclick','contextmenu','auxclick'];
  const move=e=>{if(e.pointerType==='mouse'){hover=at(e.clientX,e.clientY);repaint()}};
  const stop=()=>{picking=false;hover=null;bar.hidden=true;r.classList.remove('fb-picking');SW.forEach(t=>removeEventListener(t,swallow,true));removeEventListener('pointermove',move,true);removeEventListener('click',click,true);removeEventListener('keydown',key,true);open()};
  const click=e=>{if(ours(e.target))return;swallow(e);const el=at(e.clientX,e.clientY);if(el){const t=describe(el),dup=picks.some(p=>p.k===kind&&p.t.selector===t.selector);if(!dup&&picks.length<MAX){picks.push({id:Math.random().toString(36).slice(2)+Date.now().toString(36),k:kind,t});save()}}stop()};
  const key=e=>{if(e.key!=='Escape')return;e.preventDefault();e.stopPropagation();stop()};
  const pick=()=>{root.hidden=true;picking=true;bar.hidden=false;err.hidden=true;r.classList.add('fb-picking');SW.forEach(t=>addEventListener(t,swallow,true));addEventListener('pointermove',move,true);addEventListener('click',click,true);addEventListener('keydown',key,true);bar.querySelector('.fb-cancel').focus();repaint()};
  const fail=t=>{err.textContent=t;err.hidden=false};
  const send=async()=>{
    if(sending||msg.value.trim()==='')return;sending=true;err.hidden=true;show();
    const sent={m:msg.value,ids:picks.map(p=>p.id)};
    const page={kind,hosted:ds.hosted!==undefined};if(ds.version)page.version=ds.version;
    if(page.hosted&&location.protocol==='https:')page.url=(location.origin+location.pathname).slice(0,2000);
    const body={message:sent.m.slice(0,${MAX_REPORT_FEEDBACK_MESSAGE}),page,targets:picks.map(p=>Object.assign({},p.t,{page:p.k})),viewport:{width:innerWidth,height:innerHeight},userAgent:navigator.userAgent.slice(0,500)};
    try{
      const res=await fetch(ds.origin+ds.path,{method:'POST',mode:'cors',referrerPolicy:'no-referrer',credentials:ds.credentials!==undefined?'include':'omit',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if(!res.ok){let m='';try{const j=await res.json();if(j&&typeof j.message==='string')m=j.message}catch(e){}fail(sq(m,300)||'Screw Bugs Cloud didn'+String.fromCharCode(8217)+'t take it ('+res.status+'). Try again later.');return}
      sent.ok=true;if(synced)load();if(msg.value===sent.m)msg.value='';picks=picks.filter(p=>sent.ids.indexOf(p.id)<0);save();
      form.hidden=true;done.hidden=false;q('.fb-ok').focus();
    }catch(e){fail('Couldn'+String.fromCharCode(8217)+'t send it. Check your connection and try again.')}
    finally{if(!sent.ok&&synced)load();sending=false;show()}
  };
  load();btn.hidden=false;show();
  btn.addEventListener('click',()=>{if(!root.hidden)return close();if(!done.hidden&&!sending){done.hidden=true;form.hidden=false}open()});
  q('.fb-x').addEventListener('click',close);q('.fb-ok').addEventListener('click',()=>{done.hidden=true;form.hidden=false;close()});
  q('.fb-more').addEventListener('click',()=>{done.hidden=true;form.hidden=false;show();msg.focus()});
  root.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close()}else if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&e.target===msg){e.preventDefault();send()}});
  msg.addEventListener('input',()=>{save();show()});
  pickB.addEventListener('click',pick);bar.querySelector('.fb-cancel').addEventListener('click',stop);
  clearB.addEventListener('click',()=>{msg.value='';picks=[];focus=null;err.hidden=true;save();show();msg.focus()});
  sendB.addEventListener('click',()=>{send()});
  addEventListener('storage',e=>{if(e.key===KEY&&!sending){load();show()}});
  if(window.MutationObserver)new MutationObserver(rs=>{if((!root.hidden||picking)&&rs.some(x=>!ours(x.target instanceof Element?x.target:x.target.parentElement)))repaint()}).observe(d.body,{subtree:true,childList:true,attributes:true});
};`;
