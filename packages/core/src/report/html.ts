import { Layer } from 'effect';
import { ReportRenderer, SESSION_NOTE } from '../core/index.js';
import {
  type CaseStatus,
  isWebUrl,
  judgedLedger,
  type ReportBundle,
  runFiles,
} from '../schema/index.js';
import { type Assets, assetsOf, contentPolicy, type RenderOptions } from './assets.js';
import {
  favicon,
  generatorMeta,
  html,
  icon,
  Markup,
  promptBlock,
  safeRelative,
  statusIcon,
  textParts,
  type Value,
  webFonts,
} from './markup.js';
import {
  controlsBlock,
  type Playable,
  PLAYER_JS,
  playableSessions,
  playerWindow,
  shapeStyle,
  share,
  toggleButton,
  videoFixPrompt,
} from './player.js';
import { CHROME_LOGO } from './logos.js';
import { renderLivePage } from './live.js';
import { topBar } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { cardShot, viewerShot } from './shots.js';
import { styles } from './styles.js';
import {
  cardShots,
  caseShots,
  type CaseSpan,
  caseSpans,
  type CaseView,
  caseViews,
  checksNote,
  countsOf,
  countWords,
  browserWords,
  deviceWords,
  durationOf,
  evaluationOf,
  formatBytes,
  formatClock,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
  reportHeading,
  runMs,
  severityLabel,
  type StepState,
  statusLabel,
  statuses,
  stepParts,
  uploadNotes,
  urlAt,
  urlTimeline,
  verdictOf,
  waitNote,
} from './view.js';
import { renderWalkthrough } from './walkthrough.js';

/*
 * The report: one page, one player. At the top, the run in a line and what was asked; then the
 * player on one side and, on the other, the evaluation and one card per case. Scrolling the cases
 * drives the player: the case at the reading line is the current one, and the player plays it (in
 * a loop only when the reader turns "Loop case" on; it is off at first). Statuses come from the ledger, except that the agent's
 * write-up may mark a case failed (`judgedCase`), which the card labels as the agent's verdict
 * beside the code's result; the write-up fills its own slots and is labelled as its own.
 */

/**
 * The page's one script, allowed by its hash in the Content Security Policy. On top of the shared
 * player (see `PLAYER_JS`): the player's column learns where its top is (`--rp-top`) as the page
 * scrolls, resizes or its heading changes, so the player, its controls and the case playing now
 * fit on screen together wherever they are; the case at the reading line (30% down the view under the sticky top
 * bar, or just under the pinned player and its fade on a narrow screen) becomes current as the reader scrolls, and the player jumps to it (looping it with "Loop case" on)
 * (a case with no video to play stops the player, which says so in the video's place); a click
 * on a case, a scrubber segment or a case link makes that case current (scrolling it to the line,
 * with scroll detection held off for 700 ms meanwhile); with "Loop case" off (as it starts) the
 * current case follows the playhead. With "Skip inactive" on (as the walkthrough's, and remembered with it), it
 * jumps over the stretches where nothing happened (`idleStretches`) while it plays; a stretch that
 * runs past the end of the case being looped starts the case again instead. A timecode seeks the player there, playing on only when it was playing.
 * The status filters hide cards (a hidden current case hands over to the
 * first shown). Screenshots open in a modal viewer that steps through the case's shots (arrow
 * keys, Esc, focus back where it was). A screenshot that cannot load says so in its figure, as
 * before; errors can come before the script runs, so it also looks for images that already
 * failed. Without script: the video has its own controls, timecodes open the video at their time
 * and screenshots open the image.
 */
export const REPORT_SCRIPT = `(()=>{${PLAYER_JS}
const badImg=i=>{const f=i.closest('figure');if(!f||f.classList.contains('broken'))return;f.classList.add('broken');f.querySelectorAll('.unloaded').forEach(u=>u.removeAttribute('aria-hidden'))};
const scan=()=>d.querySelectorAll('figure img').forEach(i=>{if(i.complete&&i.naturalWidth===0)badImg(i)});
d.addEventListener('error',e=>{const t=e.target;if(t instanceof Element&&t.matches('figure img'))badImg(t)},true);
addEventListener('load',scan);
d.addEventListener('DOMContentLoaded',()=>{
  chrome();scan();
  const cards=[...d.querySelectorAll('.case[data-i]')],segs=[...d.querySelectorAll('.seg[data-case]')];
  const np=d.getElementById('rp-now'),loopB=d.getElementById('rp-loop'),skipB=d.getElementById('rp-skip'),dlg=d.getElementById('viewer');
  const idle=[...d.querySelectorAll('.idle[data-a]')].map(e=>({s:e.closest('.track').dataset.s,a:Number(e.dataset.a),b:Number(e.dataset.b)}));
  let skip=!!skipB;const sk='screw-bugs-skip';try{skip=skip&&localStorage.getItem(sk)!=='off'}catch(e){}if(skipB)skipB.setAttribute('aria-pressed',String(skip));
  const N=cards.length,dash=String.fromCharCode(8211);let cur=null,loop=false,lock=0,lastT=0,P=null,sr=0;
  const timed=c=>!!c&&c.dataset.t0!==undefined;
  const span=c=>[Number(c.dataset.t0),Number(c.dataset.t1)];
  const shown=()=>cards.filter(c=>!c.hidden);
  const line=()=>{const b=topEdge();if(matchMedia('(max-width: 900px)').matches){const s=d.querySelector('.rp-left');return s?s.getBoundingClientRect().bottom+24:b+120}return Math.round(b+(innerHeight-b)*0.3)};
  const playable=c=>timed(c)&&!!P&&P.has(c.dataset.s);
  const chip=c=>{if(!playable(c)||P.down()!==null)return '';const s=span(c);return (loop?'Looping ':'Playing ')+clock(s[0])+dash+clock(s[1])};
  const paintNow=()=>{
    if(!np||!cur)return;
    np.querySelector('.np-st').replaceChildren(cur.querySelector('.case-head .st').cloneNode(true));
    np.querySelector('.np-n').textContent=cur.dataset.i+' / '+N;
    np.querySelector('.np-title').textContent=cur.querySelector('.case-go').textContent;
    np.querySelector('.np-status').textContent=cur.dataset.label+': ';
    const ch=np.querySelector('.np-chip'),t=chip(cur);ch.querySelector('span').textContent=t||'No video';ch.classList.toggle('none',!t);
  };
  const toCard=c=>{lock=Date.now()+700;const y=c.getBoundingClientRect().top+scrollY-line()+2;scrollTo({top:Math.max(0,y),behavior:still()?'auto':'smooth'})};
  const setCurrent=(c,seek,scroll)=>{
    if(!c)return;
    if(c!==cur){if(cur){cur.classList.remove('on');cur.removeAttribute('aria-current')}cur=c;c.classList.add('on');c.setAttribute('aria-current','true');segs.forEach(x=>x.classList.toggle('on',x.dataset.case===c.dataset.id));paintNow()}
    if(seek&&P){if(playable(c)){const a=span(c)[0];lastT=a;P.load(c.dataset.s,a,P.playing())}else P.none()}
    if(scroll)toCard(c);
  };
  const caseAt=(s,t)=>{let f=null;for(const c of shown()){if(timed(c)&&c.dataset.s===s){const x=span(c);if(t>=x[0]&&t<x[1])f=c}}return f};
  const onScroll=()=>{
    if(Date.now()<lock)return;const vis=shown();if(!vis.length)return;
    const L=line();let pick=vis[0];for(const c of vis){if(c.getBoundingClientRect().top<=L)pick=c}
    const last=vis[vis.length-1];if(innerHeight+scrollY>=r.scrollHeight-2&&last.getBoundingClientRect().bottom<=innerHeight)pick=last;
    if(pick!==cur)setCurrent(pick,true,false);
  };
  const stk=d.querySelector('.rp-sticky'),head=d.querySelector('.rp-head');
  const fit=()=>{if(stk)stk.style.setProperty('--rp-top',Math.round(stk.getBoundingClientRect().top)+'px')};
  fit();addEventListener('resize',fit);addEventListener('load',fit);
  if(head&&window.ResizeObserver)new ResizeObserver(fit).observe(head);
  addEventListener('scroll',()=>{if(!sr)sr=requestAnimationFrame(()=>{sr=0;fit();onScroll()})},{passive:true});
  if(d.getElementById('rp-video'))P=player('rp',{
    broken:paintNow,fine:paintNow,
    tick:t=>{
      if(!cur||P.down()!==null||P.v.seeking)return;const s=P.cur();
      const lp=loop&&timed(cur)&&cur.dataset.s===s,x=lp?span(cur):null;
      if(lp&&!P.v.paused&&t>=x[1]-0.03&&lastT<x[1]){lastT=x[0];P.v.currentTime=x[0];return}
      if(skip&&!P.v.paused){const gap=idle.find(g=>g.s===s&&t>=g.a&&t<g.b-0.05);if(gap){let to=gap.b;if(lp&&lastT<x[1]&&to>=x[1]-0.03)to=x[0];lastT=to;P.v.currentTime=to;return}}
      if(!loop){const c=caseAt(s,t);if(c&&c!==cur)setCurrent(c,false,true)}
      lastT=t;
    },
    seek:t=>{lastT=t;const c=caseAt(P.cur(),t);if(c&&c!==cur)setCurrent(c,false,true)},
    ended:()=>{
      if(!cur)return false;
      if(loop&&timed(cur)&&cur.dataset.s===P.cur()){P.load(P.cur(),span(cur)[0],true);return true}
      if(!loop){const later=shown().find(c=>timed(c)&&Number(c.dataset.s)>Number(P.cur())&&P.has(c.dataset.s));if(later){setCurrent(later,false,true);P.load(later.dataset.s,span(later)[0],true);return true}}
      return false;
    },
  });
  if(loopB)loopB.addEventListener('click',()=>{loop=!loop;loopB.setAttribute('aria-pressed',String(loop));paintNow()});
  if(skipB)skipB.addEventListener('click',()=>{skip=!skip;skipB.setAttribute('aria-pressed',String(skip));try{localStorage.setItem(sk,skip?'on':'off')}catch(e){}});
  const filter=f=>{
    d.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.filter===f)));
    cards.forEach(c=>{c.hidden=!(f==='all'||c.dataset.status===f)});
    segs.forEach(x=>{const c=cards.find(k=>k.dataset.id===x.dataset.case);x.classList.toggle('off',!!c&&c.hidden)});
    if(cur&&cur.hidden)setCurrent(shown()[0],true,false);
  };
  d.querySelectorAll('[data-filter]').forEach(b=>b.addEventListener('click',()=>filter(b.dataset.filter)));
  d.querySelectorAll('.filters').forEach(f=>f.classList.add('live'));
  let vCase=null,vIdx=0,opener=null;
  const q=s=>dlg.querySelector(s);
  const list=c=>{const t=c&&c.querySelector('template.shots');return t?[...t.content.children]:[]};
  const showShot=()=>{
    const l=list(vCase),f=l[vIdx];if(!f)return;
    q('.v-body').replaceChildren(f.cloneNode(true));
    q('.v-st').replaceChildren(vCase.querySelector('.case-head .st').cloneNode(true));
    q('.v-title').textContent=vCase.querySelector('.case-go').textContent;
    q('.v-what').textContent=f.dataset.cap+(l.length>1?' ('+(vIdx+1)+' of '+l.length+')':'');
    q('.v-prev').disabled=vIdx===0;q('.v-next').disabled=vIdx>=l.length-1;scan();
  };
  if(dlg){
    q('.v-prev').addEventListener('click',()=>{if(vIdx>0){vIdx--;showShot()}});
    q('.v-next').addEventListener('click',()=>{if(vIdx<list(vCase).length-1){vIdx++;showShot()}});
    q('.v-close').addEventListener('click',()=>dlg.close());
    dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
    dlg.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'){e.preventDefault();q('.v-prev').click()}else if(e.key==='ArrowRight'){e.preventDefault();q('.v-next').click()}});
    dlg.addEventListener('close',()=>{q('.v-body').replaceChildren();if(opener&&opener.isConnected)opener.focus()});
  }
  d.addEventListener('click',e=>{
    const t=e.target;if(!(t instanceof Element))return;
    const tc=t.closest('a.tc[data-t]');
    if(tc){if(!P||!P.has(tc.dataset.s))return;e.preventDefault();const s=tc.dataset.s,at=Number(tc.dataset.t),c=caseAt(s,at)||tc.closest('.case')||(dlg&&dlg.open?vCase:null);if(dlg&&dlg.open)dlg.close();if(c)setCurrent(c,false,!tc.closest('.case'));lastT=at;P.load(s,at,P.playing());return}
    const go=t.closest('a[href^="#case-"]');
    if(go){const c=d.getElementById(go.getAttribute('href').slice(1));if(!c||!c.matches('.case[data-i]'))return;e.preventDefault();if(c.hidden)filter('all');toCard(c);setCurrent(c,true,false);return}
    const shot=t.closest('[data-shot]');
    if(shot&&dlg&&dlg.showModal){e.preventDefault();opener=shot;vCase=shot.closest('.case');vIdx=Number(shot.dataset.shot)||0;showShot();dlg.showModal();q('.v-close').focus();return}
    const c=t.closest('.case[data-i]');
    if(!c||t.closest('a,summary,details,input,label')||(t.closest('button')&&!t.closest('.case-go')))return;
    toCard(c);setCurrent(c,true,false);
  });
  const first=cards.find(c=>timed(c)&&(!P||P.has(c.dataset.s)))||cards[0];
  if(first){setCurrent(first,false,false);if(timed(first))lastT=span(first)[0]}
});
})();`;

/** Built outside `html` so no formatter ever adds whitespace inside: the hash is of exact text. */
const scriptTag = new Markup(`<script>${REPORT_SCRIPT}</script>`);

/**
 * Images and video load from the run folder by relative path (`'self'`, and `file:` for a report
 * opened from disk); styles are inline, but for Google Fonts' stylesheet, whose fonts come from
 * its font host; the only script is {@link REPORT_SCRIPT}, by its hash. Nothing else loads from
 * the network. A report rendered with an asset base URL also allows images and media (only) from
 * its origin (`reportCsp`).
 */
export const REPORT_CSP = contentPolicy(cspHash(REPORT_SCRIPT));

/** The report's policy when its files load from `assetOrigin` (see `RenderOptions`). */
export const reportCsp = (assetOrigin?: string): string =>
  contentPolicy(cspHash(REPORT_SCRIPT), assetOrigin);

const reportStyles = /* css */ `
.rp { max-width: 1440px; margin: 0 auto; padding-bottom: 32px; }
.rp-head { padding: 16px 32px 0; text-align: center; }
.rp-head h1 { margin: 0; font: var(--t-title); letter-spacing: var(--ls-title); color: var(--text); overflow-wrap: anywhere; }
.meta { display: flex; justify-content: center; flex-wrap: wrap; gap: 6px 20px; margin: 26px 0 0; padding: 0; list-style: none; font: var(--t-mono); color: var(--muted); }
.meta li { display: inline-flex; align-items: center; gap: 6px; }
.rp-head .prompt { margin-top: 19px; max-width: 394px; }
.filters { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; margin: 14px 0 0; }
.filters button { display: inline-flex; align-items: center; gap: 8px; height: 34px; padding: 0 16px 0 12px; border: 0; border-radius: 999px; background: var(--subtle); color: var(--text); font: var(--t-control); cursor: pointer; }
.filters button.all { padding-left: 16px; }
.filters button:hover { background: var(--subtle-hover); }
.filters button[aria-pressed="true"] { background: var(--text); color: var(--bg); }
.filters button[aria-pressed="true"]:hover { background: color-mix(in srgb, var(--text) 88%, var(--bg)); }
.filters button[aria-pressed="true"] .st { box-shadow: 0 0 0 1.5px var(--bg); }
.filters .st { width: 18px; height: 18px; }
.filters .st svg { width: 12px; height: 12px; }
.filters:not(.live) { display: none; }
.alert { max-width: 760px; margin: 22px auto 0; padding: 12px 16px; border: 1px solid var(--fail); border-radius: 12px; background: var(--bg-2); color: var(--text); overflow-wrap: anywhere; }
.alert strong { color: var(--fail-text); }

.rp-main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 430px); gap: 42px; align-items: start; padding: 78px 32px 0; }
.rp-left { align-self: stretch; }
/* The player, its controls and the case playing now fit on screen together wherever they are: a
   column no taller than the view below its top (\`--rp-top\`, set by the page's script as it
   scrolls; without script, where it sticks) less \`--fit-gap\`. Everything in it keeps its own
   height but the player, which shrinks to what is left; its window then fits that space, at the
   recording's shape (\`--win-h\` and \`--win-w\` are what the window adds around the screen).
   \`--win-cap\` is the widest the window may be; \`--player-cap\` the tallest the player may be. */
/* Over the case segments, an inactive stretch dims the segment under it. */
.rp-sticky .idle { background: color-mix(in srgb, var(--bg) 55%, transparent); pointer-events: none; }
.rp-sticky { --stuck: calc(var(--bar) + 20px); --fit-gap: 20px; --win-cap: 100cqw; position: sticky; top: var(--stuck); display: flex; flex-direction: column; max-height: calc(100dvh - max(var(--rp-top, 0px), var(--stuck)) - var(--fit-gap)); container-type: inline-size; }
.rp-sticky > * { flex: none; }
.rp-sticky > .player { flex: 0 1 auto; min-height: 0; height: calc((var(--win-cap) - var(--win-w)) / var(--arw, 1.6) + var(--win-h)); max-height: var(--player-cap, none); container-type: size; }
.rp-sticky > .player.broken { height: auto; container-type: normal; }
.rp-sticky .window { width: min(var(--win-cap), calc((100cqh - var(--win-h)) * var(--arw, 1.6) + var(--win-w))); margin: 0 auto; }
.rp-sticky .controls { width: 100%; }
.device-mobile .rp-sticky { --win-cap: min(360px, 100cqw); }
/* The cases column scrolls with the page (the current case follows the window's scroll). Where it
   goes under the top bar, and where it runs on past the bottom of the view, it fades out. Each fade
   is the column's own first or last \`--fade\` of space, kept empty and sticky: at rest it lies over
   nothing, so a fade shows only where content is cut off, in any browser. Clicks go through. */
.rp-right { --fade: 32px; margin-top: calc(-1 * var(--fade)); }
.rp-right::before, .rp-right::after { content: ""; display: block; position: sticky; z-index: 1; height: var(--fade); pointer-events: none; }
.rp-right::before { top: var(--bar); background: linear-gradient(var(--bg), transparent); }
.rp-right::after { bottom: 0; background: linear-gradient(transparent, var(--bg)); }
.nowplaying { display: flex; align-items: center; gap: 12px; margin: 14px 0 0; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); }
.np-n { font: var(--t-mono); color: var(--muted); white-space: nowrap; }
.np-title { flex: 1; min-width: 0; font: var(--t-heading-sm); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.np-chip { background: var(--accent-subtle); color: var(--text); }
.np-chip.none svg { display: none; }
.video-notes { margin: 12px 0 0; padding: 0; list-style: none; font: var(--t-control); color: var(--muted); }
.video-notes li { margin: 4px 0; overflow-wrap: anywhere; }

.eval { padding: 0 0 26px; }
.eval .verdict { margin: 0; font: var(--t-lead); letter-spacing: var(--ls-lead); color: var(--text); overflow-wrap: anywhere; }
.eval .counts { margin: 8px 0 0; font: var(--t-body-lg); color: var(--muted); }
.eval .counts a { color: inherit; }
.by { margin: 6px 0 0; font: var(--t-mono); color: var(--header); }
.issues { list-style: none; margin: 18px 0 0; padding: 0; display: grid; gap: 12px; }
.issue { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 2px 10px; }
.issue .st { width: 20px; height: 20px; margin-top: 1px; }
.issue h3 { margin: 0; font: var(--t-heading-sm); color: var(--text); overflow-wrap: anywhere; }
.issue p { grid-column: 2; margin: 2px 0 0; font: var(--t-body); color: var(--muted); overflow-wrap: anywhere; }
.issue .sev { font: var(--t-mono); color: var(--header); }
.issue .on-cases a { color: var(--muted); }
.fix-first { display: flex; gap: 22px; align-items: baseline; margin: 18px 0 0; padding: 12px 14px; border-radius: 12px; background: var(--bg-2); font: var(--t-body-tight); color: var(--text); }
.fix-first .k { font: var(--t-small-strong); color: var(--muted); text-transform: uppercase; white-space: nowrap; }
.fix-first span:last-child { overflow-wrap: anywhere; }
.not-tested { margin: 18px 0 0; padding: 12px 14px; border: 1px dashed var(--border-strong); border-radius: 12px; font: var(--t-body); }
.not-tested h3 { margin: 0 0 6px; font: var(--t-heading-sm); }
.not-tested ul { margin: 0; padding-left: 18px; }
.not-tested li { margin: 3px 0; overflow-wrap: anywhere; }
.not-tested .why { color: var(--muted); }

.cases { display: grid; gap: 12px; }
.case { position: relative; padding: 16px 16px 14px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg-2); cursor: pointer; scroll-margin-top: 20px; transition: background-color var(--ease), border-color var(--ease); }
.case:not(.on):hover { border-color: var(--border-strong); }
.case.on { background: var(--accent-subtle); border-color: var(--accent-border); }
.case-head { display: flex; align-items: center; gap: 12px; }
.case-head h3 { flex: 1; min-width: 0; margin: 0; font: var(--t-card-title); color: var(--text); }
.case-go { all: unset; cursor: pointer; overflow-wrap: anywhere; }
.case-go:focus-visible { outline: 2px solid transparent; border-radius: 4px; box-shadow: var(--focus); }
.case-head .st-label { margin-left: 6px; }
.time { flex: none; }
.case.on .time { background: var(--accent); color: var(--on-accent); font: var(--t-mono-strong); }
.eq { display: none; gap: 2px; align-items: flex-end; height: 10px; }
.case.on .eq { display: inline-flex; }
.eq i { width: 2px; height: 100%; background: currentColor; animation: eq 0.9s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: -.3s; } .eq i:nth-child(3) { animation-delay: -.6s; }
@keyframes eq { 0%, 100% { transform: scaleY(.3); } 50% { transform: scaleY(1); } }
.eq i { transform-origin: bottom; }
.agent-verdict { margin: 8px 0 0 34px; color: var(--st); font: var(--t-control); overflow-wrap: anywhere; }
.agent-verdict .k { font: var(--t-small-strong); margin-right: 6px; }
.agent-verdict .checked { display: block; margin-top: 2px; color: var(--muted); font: var(--t-small); }
.reason { margin: 8px 0 0 34px; color: var(--st); font: var(--t-control); white-space: pre-wrap; overflow-wrap: anywhere; }
.thumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 12px 0 0 34px; }
.thumb { margin: 0; width: 92px; }
.thumb.large { width: auto; }
/* A thumbnail whose image cannot load grows to say so in words. */
.thumb.broken { width: 100%; }
.thumb.broken .frame { width: 100%; }
.thumb .frame { width: 92px; border-radius: 6px; box-shadow: 0 0 0 1px var(--border); background: var(--bg); }
.thumb .frame:focus-visible { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.thumbs.large { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
.thumbs.large.one { grid-template-columns: minmax(0, 1fr); }
.thumb.large .frame { width: 100%; }
.thumb.role-actual .frame { box-shadow: 0 0 0 2px var(--fail); }
.thumb.role-actual .frame:focus-visible { box-shadow: 0 0 0 2px var(--fail), 0 0 0 5px var(--ring-soft); }
.thumb figcaption { margin-top: 6px; font: var(--t-small); color: var(--muted); }
.thumb.role-actual figcaption { font: var(--t-small-strong); color: var(--fail-text); }
.thumb.missing { font: var(--t-small); color: var(--muted); }
.more-shots { display: inline-grid; place-items: center; min-width: 36px; height: 30px; padding: 0 10px; border-radius: 999px; background: var(--subtle); color: var(--muted); font: var(--t-small); text-align: center; text-decoration: none; }
.more-shots:hover { background: var(--subtle-hover); color: var(--text); }
.thumbs.large .more-shots { justify-self: start; }
.case-more { margin: 12px 0 0 34px; font: var(--t-body); cursor: auto; }
/* A collapsible: its chevron turns down when open. */
.case-more summary { display: flex; align-items: center; gap: 4px; list-style: none; cursor: pointer; color: var(--muted); font: var(--t-control); width: fit-content; border-radius: 4px; }
.case-more summary::-webkit-details-marker { display: none; }
.case-more summary:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.case-more .chev { margin-left: -2px; transition: transform .2s ease; }
.case-more[open] .chev { transform: rotate(90deg); }
.case-more[open] summary { margin-bottom: 10px; }
.case-id { margin: 0 0 8px; font: var(--t-small); color: var(--muted); }
.success, .continued { margin: 0 0 10px; overflow-wrap: anywhere; }
.success .k, .continued .k { color: var(--muted); }
.video-problem { margin: 0 0 10px; color: var(--fail-text); }
.steps { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--bg); }
.step { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: baseline; gap: 8px; padding: 7px 10px; border-top: 1px solid var(--border); }
.step:first-child { border-top: 0; }
.step-n { font: var(--t-mono); color: var(--muted); text-align: right; }
.step-text { overflow-wrap: anywhere; }
.step-text code { padding: 1px 5px; border-radius: 4px; background: var(--subtle); }
.step-text q.value { font-weight: 500; }
.step-files { display: block; margin-top: 4px; font: var(--t-small); color: var(--muted); }
.step-file { display: block; }
.step-state { grid-column: 2 / -1; font: var(--t-small); color: var(--muted); }
.step.st-not-run .step-text, .step.st-not-run .step-n { color: var(--muted); }
.step.st-decided { background: var(--bg-2); box-shadow: inset 3px 0 0 var(--sc); }
.step.st-decided .step-state { color: var(--st); font-weight: 500; }
.tc { display: inline-block; font: var(--t-mono); padding-block: 2px; color: var(--text); background: var(--subtle); border-radius: 999px; padding: 0 8px; text-decoration: none; white-space: nowrap; }
a.tc:hover { background: var(--accent); color: var(--on-accent); }
.tc.off { background: none; color: var(--muted); }
.writeup { margin: 14px 0 0; }
.writeup h4 { margin: 12px 0 4px; font: var(--t-small-strong); }
.writeup ul { margin: 0; padding-left: 18px; }
.writeup li { margin-bottom: 3px; overflow-wrap: anywhere; }
.moments { list-style: none; margin: 0; padding: 0; }
.moments li { display: flex; gap: 10px; align-items: baseline; padding: 3px 0; overflow-wrap: anywhere; }
.observed { margin-top: 10px; padding: 8px 12px; border: 1px dashed var(--border-strong); border-radius: 10px; }
.observed h4 { margin-top: 0; }

.after { margin-top: 36px; display: grid; gap: 28px; font: var(--t-body); }
.after h2 { margin: 0 0 10px; font: var(--t-card-title); }
.next { margin: 0; padding-left: 20px; }
.next li { margin: 5px 0; overflow-wrap: anywhere; }
.details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 16px; margin: 0; }
.details dt { color: var(--muted); }
.details dd { margin: 0; overflow-wrap: anywhere; }
.state-errored { color: var(--fail-text); font-weight: 500; }
.details .file { font: var(--t-mono); }
.details p { margin: 10px 0 0; color: var(--muted); }
.foot { font: var(--t-small); color: var(--muted); }
.foot p { margin: 4px 0; }

.viewer { width: min(1100px, calc(100vw - 32px)); max-width: none; max-height: calc(100vh - 32px); padding: 0; border: 1px solid var(--border); border-radius: 14px; background: var(--bg); color: var(--text); box-shadow: var(--shadow); overflow: hidden; }
/* A dialog: it and its overlay fade and zoom in, as shadcn/ui's do. */
.viewer[open] { display: flex; flex-direction: column; animation: viewer-in .15s ease-out; }
.viewer::backdrop { background: var(--scrim); }
.viewer[open]::backdrop { animation: scrim-in .15s ease-out; }
@keyframes viewer-in { from { opacity: 0; transform: scale(.95); } }
@keyframes scrim-in { from { opacity: 0; } }
.v-body { flex: 1; min-height: 0; overflow: auto; background: var(--bg-2); }
.v-body .vshot { margin: 0; }
.v-body .frame { background: var(--bg-2); }
.v-body figcaption { padding: 10px 16px; font: var(--t-control); color: var(--muted); }
.v-body .cap { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
.v-body .shot-id, .v-body .file { font: var(--t-mono); color: var(--muted); }
.v-bar { display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 16px; border-top: 1px solid var(--border); background: var(--bg); }
.v-cap { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; font: var(--t-body); }
.v-what { color: var(--muted); }
.v-bar button { display: grid; place-items: center; width: 44px; height: 44px; border: 0; border-radius: 50%; background: var(--subtle); color: var(--text); cursor: pointer; }
.v-bar button:hover { background: var(--subtle-hover); }

@media (max-width: 900px) {
  .rp-head { padding: 20px 16px 0; }
  .rp-head h1 { font-size: 24px; line-height: 30px; }
  .filters button { height: 44px; }
  .rp-main { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 18px 0 0; }
  /* The player no wider than on a phone, centered: in a window wider than a phone, a full-width
     player would be pinned so tall that little room is left to read the cases under it. Its strip
     stays full width, so the cases still scroll out of sight under it. */
  .rp-sticky { max-width: 416px; margin: 0 auto; }
  /* The player is pinned under the top bar; the cases fade out under it instead. */
  .rp-left { position: sticky; top: var(--bar); z-index: 2; background: var(--bg); padding: 8px 12px 10px; }
  .rp-left::after { content: ""; position: absolute; top: 100%; left: 0; right: 0; height: var(--fade); background: linear-gradient(var(--bg), transparent); pointer-events: none; }
  .rp-main { --fade: 24px; }
  .rp-right { margin-top: 0; }
  .rp-right::before { position: static; background: none; }
  /* Pinned with its padding under the top bar, the player about two fifths of the view high. */
  .rp-sticky { position: static; --stuck: calc(var(--bar) + 8px); --fit-gap: 10px; --player-cap: calc(42vh - var(--bar) / 2 + var(--win-h)); }
  .device-mobile .rp-sticky { --win-cap: min(180px, 100cqw); --player-cap: calc(30vh - var(--bar) / 2 + var(--win-h)); }
  .rp-sticky .window { box-shadow: none; }
  .nowplaying { margin-top: 8px; padding: 8px 10px; }
  .nowplaying .np-chip { display: none; }
  .video-notes { display: none; }
  .rp-right { padding: 0 16px; }
  .reason, .agent-verdict, .thumbs, .case-more { margin-left: 0; }
  .play, .full { width: 44px; height: 44px; }
  .speed button { height: 38px; }
}
/* Between a small window and the two columns, the cases as wide as the player, so their lines do
   not run across the whole window; narrower windows give them all of their width. */
@media (min-width: 641px) and (max-width: 900px) {
  .rp-right { max-width: 440px; margin: 0 auto; }
}
`;

const caseAnchor = (id: string) => `case-${id}`;

/** A timecode: a link that opens the video at that time, which the page's script turns into a
 * seek of the one player. The time is in the text either way. */
const timecode = (
  sessions: ReadonlyMap<number, string>,
  session: number,
  ms: number,
  label?: string,
) => {
  const src = sessions.get(session);
  const text = formatTimecode(ms);
  if (src === undefined) return html`<span class="tc off">${text}</span>`;
  const t = fragmentSeconds(ms);
  return html`<a
    class="tc"
    href="${`${src}#t=${t}`}"
    data-s="${String(session)}"
    data-t="${t}"
    aria-label="${`Play the video from ${text}${label ? `: ${label}` : ''}`}"
    >${text}</a
  >`;
};

const stepStateLabel: Record<StepState, string> = {
  done: '',
  decided: 'Decided the result',
  'not-run': 'Not run',
  unknown: '',
};

/** The files an upload step sends: name, size once it ran, and what the job says each is. */
const uploadFiles = (step: CaseView['steps'][number]) => {
  const files = uploadNotes(step.step, step.timing?.files);
  return files.length === 0
    ? ''
    : html`<span class="step-files"
        >${files.map(
          (file) =>
            html`<span class="step-file"
              ><code>${file.name}</code>${
                file.size !== undefined
                  ? html` <span class="note">${formatBytes(file.size)}</span>`
                  : ''
              }${
                file.note !== undefined ? html` <span class="note">(${file.note})</span>` : ''
              }${file.about !== undefined ? html`: ${file.about}` : ''}</span
            >`,
        )}</span
      >`;
};

const stepRow = (
  view: CaseView,
  step: CaseView['steps'][number],
  sessions: ReadonlyMap<number, string>,
) => {
  const wait = waitNote(step.step, step.state === 'done' || step.state === 'decided');
  const decided = step.state === 'decided';
  return html`<li
    class="step st-${step.state}${decided ? ` s-${view.checkStatus}` : ''}"
    ${decided ? html` aria-current="step"` : ''}
  >
    <span class="step-n">${step.index}</span>
    <span class="step-text"
      >${textParts(stepParts(step.step))}${
        step.implicit
          ? html` <span class="note">(added: every case starts at the job URL)</span>`
          : ''
      }${wait !== undefined ? html` <span class="note">(${wait})</span>` : ''}${uploadFiles(step)}</span
    >
    <span class="step-time"
      >${step.timing ? timecode(sessions, view.entry.session ?? 1, step.timing.startMs) : ''}</span
    >
    ${stepStateLabel[step.state] ? html`<span class="step-state">${stepStateLabel[step.state]}</span>` : ''}
  </li>`;
};

const list = (items: ReadonlyArray<string> | undefined) =>
  items && items.length > 0
    ? html`<ul>
        ${items.map((item) => html`<li>${item}</li>`)}
      </ul>`
    : html`<p class="note">Nothing noted.</p>`;

/** The agent's did / worked / didn't, key moments and unchecked observations for one case. */
const caseWriteUp = (view: CaseView, sessions: ReadonlyMap<number, string>) => {
  const written = view.findings;
  if (written === undefined) return '';
  const moments = written.keyMoments ?? [];
  const observed = written.observed ?? [];
  return html`<div class="writeup">
    <p class="by">The agent's write-up</p>
    <h4>What we did</h4>
    ${list(written.did)}
    <h4>What worked</h4>
    ${list(written.worked)}
    <h4>What didn't</h4>
    ${list(written.didnt)}
    ${
      moments.length > 0
        ? html`<h4>Key moments</h4>
            <ol class="moments">
              ${moments
                .toSorted((a, b) => a.ms - b.ms)
                .map(
                  (m) =>
                    html`<li>
                      ${timecode(sessions, view.entry.session ?? 1, m.ms, m.label)}<span
                        >${m.label}</span
                      >
                    </li>`,
                )}
            </ol>`
        : ''
    }
    ${
      observed.length > 0
        ? html`<div class="observed">
            <h4>Observed, not checked by a step</h4>
            <ul>
              ${observed.map((o) => html`<li>${o}</li>`)}
            </ul>
          </div>`
        : ''
    }
  </div>`;
};

/* The meta row's icons and the now-playing chip's, from Lucide (see `icons.ts`). */
const clockIcon = icon('timer', { size: 15 });
const desktopIcon = icon('monitor', { size: 15 });
const phoneIcon = icon('smartphone', { size: 15 });
const loopIcon = icon('refresh-cw', { size: 14, strokeWidth: 2.25 });

/** The meta row's browser: Chrome's logo and words for Chrome or Chromium, the words alone for
 * any other; nothing for a run that recorded no browser. */
const browserItem = (bundle: ReportBundle) => {
  const words = browserWords(bundle.browser);
  return words === undefined
    ? ''
    : html`<li>
        ${words.chromeLogo ? new Markup(CHROME_LOGO) : ''}<span class="sr">Browser: </span
        >${words.text}
      </li>`;
};

/** The time chip of a case: `0:05–0:12`, its playing marker, or nothing without times. */
const timeChip = (span: CaseSpan | undefined) =>
  span === undefined
    ? ''
    : html`<span class="chip time"
        ><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span
        ><span class="sr">Plays </span>${formatClock(span.startMs)}–${formatClock(span.endMs)}</span
      >`;

/** One case: what it is, how it ended, its screenshots, and (folded) its steps and write-up. */
const caseCard = (
  view: CaseView,
  position: number,
  span: CaseSpan | undefined,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) => {
  const { entry } = view;
  const shots = caseShots(view);
  const { large, small, more } = cardShots(shots);
  const shown = [...large, ...small];
  const firstHidden = shots.findIndex((s) => !shown.includes(s));
  const hiddenFile = firstHidden >= 0 ? safeRelative(shots[firstHidden]!.shot.path) : undefined;
  const moreLink =
    more > 0 && firstHidden >= 0
      ? html`<a
          class="more-shots"
          href="${hiddenFile === undefined ? '#' : assets.url(hiddenFile)}"
          target="_blank"
          rel="noopener"
          data-shot="${String(firstHidden)}"
          aria-label="${`${more} more ${more === 1 ? 'screenshot' : 'screenshots'}`}"
          >+${more}</a
        >`
      : '';
  const thumbs = shown.map((s) => cardShot(view, s, shots.indexOf(s), large.includes(s), assets));
  const success = view.spec?.success?.trim();
  const session = entry.session ?? 1;
  const timed = span !== undefined && sessions.has(span.session);
  return html`<article
    class="case s-${entry.status}"
    id="${caseAnchor(entry.id)}"
    data-i="${String(position)}"
    data-id="${entry.id}"
    data-status="${entry.status}"
    data-label="${statusLabel[entry.status]}"
    ${
      timed
        ? html` data-s="${String(span.session)}" data-t0="${fragmentSeconds(span.startMs)}"
          data-t1="${fragmentSeconds(span.endMs)}"`
        : ''
    }
  >
    <div class="case-head">
      ${statusIcon(entry.status)}
      <h3>
        <button type="button" class="case-go">${entry.title}</button
        ><span class="${entry.status === 'passed' ? 'sr' : 'st-label'}"
          ><span class="sr">: </span>${statusLabel[entry.status]}</span
        >
      </h3>
      ${timeChip(span)}
    </div>
    ${
      view.agentFailed !== undefined
        ? html`<p class="agent-verdict">
            <span class="k">Agent's verdict</span>${view.agentFailed}
            <span class="checked">${checksNote(view.checkStatus)}</span>
          </p>`
        : ''
    }
    ${entry.reason ? html`<p class="reason">${entry.reason}</p>` : ''}
    ${
      shown.length > 0
        ? html`<div
            class="${`thumbs${large.length > 0 ? ' large' : ''}${large.length === 1 ? ' one' : ''}`}"
          >
            ${thumbs} ${moreLink}
          </div>`
        : ''
    }
    <details class="case-more">
      <summary>${icon('chevron-right', { size: 14, className: 'chev' })}Steps and details</summary>
      <p class="case-id">
        <code>${entry.id}</code>${view.spec ? '' : html` · no steps recorded for this case`}
      </p>
      ${view.video?.problem ? html`<p class="video-problem">Video missing or incomplete: ${view.video.problem}</p>` : ''}
      ${
        entry.continuedFrom === undefined
          ? ''
          : html`<p class="continued">
              <span class="k">Continued</span> from case
              <a href="#${caseAnchor(entry.continuedFrom)}"><code>${entry.continuedFrom}</code></a
              >, on the page it ended on
            </p>`
      }
      ${success ? html`<p class="success"><span class="k">Success looks like</span> ${success}</p>` : ''}
      ${
        view.steps.length > 0
          ? html`<ol class="steps">
              ${view.steps.map((step) => stepRow(view, step, sessions))}
            </ol>`
          : ''
      }
      ${caseWriteUp(view, sessions)}
    </details>
    <template class="shots"
      >${shots.map((s) =>
        viewerShot(
          s,
          s.shot.shot?.atMs !== undefined ? timecode(sessions, session, s.shot.shot.atMs) : '',
          assets,
        ),
      )}</template
    >
  </article>`;
};

/** The evaluation: the verdict, the counts, the issues to fix and the one to fix first. */
const evaluationBlock = (bundle: ReportBundle, views: ReadonlyArray<CaseView>) => {
  const evaluation = evaluationOf(bundle);
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  const notTested = bundle.findings?.notTested ?? [];
  return html`<section class="eval" aria-labelledby="eval-title">
    <h2 class="verdict" id="eval-title">${evaluation.verdict}</h2>
    <p class="counts">
      ${evaluation.counts}${
        notTested.length > 0 && !evaluation.byAgent
          ? html` <a href="#not-tested">${notTested.length} not tested</a>`
          : ''
      }
    </p>
    <p class="by">
      ${evaluation.byAgent ? "Verdict and issues: the agent's write-up. " : ''}Statuses: decided by
      code in a real browser${agentFailedNote(views)}.
    </p>
    ${
      evaluation.issues.length > 0
        ? html`<ul class="issues">
            ${evaluation.issues.map(
              (issue) =>
                html`<li class="issue">
                  ${statusIcon('failed')}
                  <h3>${issue.title} <span class="sev">${severityLabel[issue.severity]}</span></h3>
                  <p>${issue.why}</p>
                  <p class="on-cases">
                    ${issue.caseIds.flatMap((id) => {
                      const view = byId.get(id);
                      return view === undefined
                        ? []
                        : [
                            html`<a href="${`#${caseAnchor(id)}`}">${view.entry.title}</a>
                              <span class="sr">(${statusLabel[view.entry.status]})</span> `,
                          ];
                    })}
                  </p>
                </li>`,
            )}
          </ul>`
        : bundle.findings
          ? html`<p class="note">The agent listed nothing to fix.</p>`
          : ''
    }
    ${
      evaluation.fixFirst
        ? html`<p class="fix-first">
            <span class="k">Fix first</span><span>${evaluation.fixFirst.title}</span>
          </p>`
        : ''
    }
    ${
      notTested.length > 0
        ? html`<div class="not-tested" id="not-tested">
            <h3>Not tested</h3>
            <ul>
              ${notTested.map((item) => html`<li><strong>${item.what}</strong> <span class="why">${item.why}</span></li>`)}
            </ul>
          </div>`
        : ''
    }
  </section>`;
};

/** `; 2 marked failed by the agent's review`, when its findings mark any case failed. */
const agentFailedNote = (views: ReadonlyArray<CaseView>): string => {
  const n = views.filter((v) => v.agentFailed !== undefined).length;
  return n === 0 ? '' : `; ${n} marked failed by the agent's review`;
};

const filterBlock = (bundle: ReportBundle) => {
  const counts = countsOf(judgedLedger(bundle.ledger, bundle.findings).cases);
  const order: ReadonlyArray<CaseStatus> = [...statuses.filter((s) => s !== 'passed'), 'passed'];
  return html`<div class="filters" role="group" aria-label="Show cases">
    <button type="button" class="all" data-filter="all" aria-pressed="true">
      All ${bundle.ledger.cases.length}
    </button>
    ${order
      .filter((s) => counts[s] > 0)
      .map(
        (s) =>
          html`<button type="button" data-filter="${s}" aria-pressed="false">
            ${statusIcon(s)}${countWords(s, counts[s])}
          </button>`,
      )}
  </div>`;
};

/** The player, its controls with one segment per case, and the case playing now. */
const playerBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  playable: ReadonlyArray<Playable>,
  hosted: boolean,
) => {
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const firstCase = views.find((v) => {
    const span = spans.get(v.entry.id);
    return span !== undefined && sessions.has(span.session);
  });
  const firstSpan = firstCase ? spans.get(firstCase.entry.id) : undefined;
  const first = playable.find((p) => p.number === firstSpan?.session) ?? playable[0];
  const problems = (bundle.ledger.sessions ?? []).filter((s) => s.videoProblem || !s.video);
  const idle = idleStretches(bundle);
  const notes =
    problems.length > 0
      ? html`<ul class="video-notes">
          ${problems.map(
            (s) =>
              html`<li>
                Session ${s.number}: video missing or
                incomplete${s.videoProblem ? `: ${s.videoProblem}` : ': the video file was not saved.'}
              </li>`,
          )}
        </ul>`
      : '';
  if (first === undefined)
    return html`<p class="novideo" role="note">
        <strong>This run has no video</strong>, so its cases cannot be played. Their results and
        screenshots are all here.
      </p>
      ${notes}`;
  const urls = urlTimeline(bundle, views);
  const startMs = firstSpan?.startMs ?? 0;
  const firstEntry = firstCase?.entry ?? views[0]?.entry;
  return html`${playerWindow({
      prefix: 'rp',
      sessions: playable,
      first,
      startMs,
      urls,
      initialUrl: urlAt(urls, first.number, startMs),
      none: html`<strong>This case has no video</strong>, so it cannot be played. Its result and
        screenshots are in its card.`,
      ...(hosted ? {} : { fixPrompt: videoFixPrompt(bundle.jobId) }),
    })}
    ${controlsBlock({
      prefix: 'rp',
      bundle,
      sessions: playable,
      progress: false,
      label: 'Seek in the recording; each segment is a case',
      marks: (session, length) =>
        views
          .flatMap((view) => {
            const span = spans.get(view.entry.id);
            if (span === undefined || span.session !== session) return [];
            return [
              html`<span
                class="seg s-${view.entry.status}"
                data-case="${view.entry.id}"
                title="${`${view.entry.title} (${statusLabel[view.entry.status]})`}"
                style="${`left:${share(span.startMs, length)};width:calc(${share(span.endMs - span.startMs, length)} - 2px)`}"
              ></span>`,
            ];
          })
          .concat(
            idle
              .filter((g) => g.session === session)
              .map(
                (g) =>
                  html`<span
                    class="idle"
                    data-a="${fragmentSeconds(g.fromMs)}"
                    data-b="${fragmentSeconds(g.toMs)}"
                    style="${`left:${share(g.fromMs, length)};width:${share(g.toMs - g.fromMs, length)}`}"
                  ></span>`,
              ),
          ),
      toggles: html`${toggleButton('rp-loop', html`Loop<span class="wide"> case</span>`, false)}${
        idle.length > 0
          ? toggleButton('rp-skip', html`Skip<span class="wide"> inactive</span>`, true)
          : ''
      }`,
    })}
    <div class="nowplaying" id="rp-now" aria-live="polite">
      <span class="np-st">${firstEntry ? statusIcon(firstEntry.status) : ''}</span>
      <span class="np-n"
        >${firstEntry ? `${views.findIndex((v) => v.entry === firstEntry) + 1} / ${views.length}` : ''}</span
      >
      <span class="sr np-status">${firstEntry ? `${statusLabel[firstEntry.status]}: ` : ''}</span>
      <span class="np-title">${firstEntry?.title ?? ''}</span>
      <span class="chip np-chip"
        >${loopIcon}<span
          >${firstSpan ? `Playing ${formatClock(firstSpan.startMs)}–${formatClock(firstSpan.endMs)}` : ''}</span
        ></span
      >
    </div>
    ${notes}`;
};

const videoSummary = (bundle: ReportBundle, assets: Assets) => {
  const sessions = bundle.ledger.sessions ?? [];
  if (sessions.length === 0) return html`<span class="note">none recorded</span>`;
  return sessions.map((session) => {
    const href = safeRelative(session.video);
    const length =
      session.videoDurationMs !== undefined ? ` (${formatTimecode(session.videoDurationMs)})` : '';
    return html`<span class="video-line"
      >${href ? html`<a class="file" href="${assets.url(href)}">${href}</a>${length}` : html`<span class="note">no video</span>`}${
        session.videoProblem || !href
          ? html` Video missing or incomplete:
            ${session.videoProblem ?? 'the video file was not saved.'}`
          : ''
      }
    </span>`;
  });
};

const detail = (term: string, value: Value) =>
  html`<dt>${term}</dt>
    <dd>${value}</dd>`;

/**
 * The version that ran the job, and the one that built this report when that is another (a run
 * re-rendered later by a newer version, say).
 */
const versionDetail = (bundle: ReportBundle) => {
  const ran = bundle.ledger.version;
  const built = bundle.generator?.version;
  const run = ran ?? html`<span class="note">unknown</span>`;
  return built === undefined || built === ran
    ? run
    : html`${run} <span class="note">· report built with ${built}</span>`;
};

/**
 * The run's details, all from the run: what it checks, where, when, and its raw files. The raw
 * files are left out when `hosted` (an asset base URL): a host stores the screenshots and videos,
 * never the run's JSON files, so links to them would only fail.
 */
const runDetails = (bundle: ReportBundle, assets: Assets, hosted: boolean) => {
  const { spec, ledger, summary } = bundle;
  const duration = durationOf(bundle.startedAt, bundle.finishedAt);
  const findings = assets.url(runFiles.findings);
  const rawData = detail(
    'Raw data',
    html`<a class="file" href="${assets.url(bundle.files.ledger)}">${bundle.files.ledger}</a> ·
      <a class="file" href="${assets.url(runFiles.job)}">${runFiles.job}</a> ·
      <a class="file" href="${assets.url(runFiles.evidence)}">${runFiles.evidence}</a>${
        bundle.findings ? html` · <a class="file" href="${findings}">${runFiles.findings}</a>` : ''
      }`,
  );
  return html`<section class="details" aria-labelledby="details-title">
    <h2 id="details-title">Run details</h2>
    <dl>
      ${detail('Checks', html`${summary.text}${summary.derived ? html` <span class="note">(summarized from case titles)</span>` : ''}`)}
      ${detail('Target', isWebUrl(spec.url) ? html`<a href="${spec.url}" rel="noopener noreferrer">${spec.url}</a>` : spec.url)}
      ${detail(
        'Job',
        html`<code>${bundle.jobId}</code> ·
          <span class="state state-${ledger.state}">${ledger.state.replaceAll('_', ' ')}</span>`,
      )}
      ${detail('Device', bundle.device.label)}
      ${detail('Started', html`<time datetime="${bundle.startedAt}">${formatTime(bundle.startedAt)}</time>`)}
      ${detail(
        'Finished',
        bundle.finishedAt
          ? html`<time datetime="${bundle.finishedAt}">${formatTime(bundle.finishedAt)}</time>`
          : html`<span class="note">not yet</span>`,
      )}
      ${detail('Duration', duration ?? html`<span class="note">n/a</span>`)}
      ${detail('Video', videoSummary(bundle, assets))}
      ${detail('screw-bugs', versionDetail(bundle))} ${hosted ? '' : rawData}
    </dl>
    ${ledger.sessions && ledger.sessions.length > 0 ? html`<p>${SESSION_NOTE}</p>` : ''}
  </section>`;
};

const viewerDialog = html`<dialog class="viewer" id="viewer" aria-labelledby="viewer-cap">
  <div class="v-body"></div>
  <div class="v-bar">
    <p class="v-cap" id="viewer-cap">
      <span class="v-st"></span><span class="v-title"></span><span aria-hidden="true">·</span
      ><span class="v-what"></span>
    </p>
    <button type="button" class="v-prev" aria-label="Previous screenshot">
      ${icon('chevron-left', { size: 18 })}
    </button>
    <button type="button" class="v-next" aria-label="Next screenshot">
      ${icon('chevron-right', { size: 18 })}
    </button>
    <button type="button" class="v-close" aria-label="Close">${icon('x', { size: 18 })}</button>
  </div>
</dialog>`;

/**
 * A self-contained HTML report: inline CSS, one inline script, and from the network only Geist
 * and Geist Mono from Google Fonts (system fonts offline). Screenshots and the video are linked by
 * paths relative to the run folder, so the page works from disk and after the folder is zipped or
 * moved; or, with `options.assetBaseUrl`, under that URL (see `RenderOptions`), and then without
 * the details' raw data row (a host keeps no JSON files). With no options the page is exactly the
 * local one. Code lays out every part and decides every status; the
 * agent's write-up, when it submitted one, fills fixed slots and is labelled as its own. Every
 * piece of text from the job, the page or the agent is escaped.
 */
export const renderHtmlReport = (bundle: ReportBundle, options?: RenderOptions): string => {
  const { spec, ledger, findings } = bundle;
  const assets = assetsOf(options);
  const views = caseViews(bundle);
  const spans = caseSpans(bundle);
  const playable = playableSessions(bundle, assets);
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const nextTests = findings?.nextTests ?? [];
  // A page, not a file to load: relative even with an asset base URL (see `assets.ts`).
  const walkthrough = safeRelative(bundle.files.walkthrough);
  const length = runMs(bundle);
  const ended = ledger.state === 'finished' || ledger.state === 'errored';
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${generatorMeta(bundle)}
        <meta http-equiv="Content-Security-Policy" content="${reportCsp(assets.origin)}" />
        ${favicon} ${webFonts}
        <title>
          ${`${findings?.headline ?? verdictOf(bundle)} · screw-bugs report ${bundle.jobId}`}
        </title>
        <style>
          ${new Markup(styles + reportStyles)}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`rp device-${bundle.device.kind}`}" style="${shapeStyle(bundle)}">
          ${topBar(bundle.startedAt, bundle.jobId, walkthrough ? { href: walkthrough, name: 'Walkthrough', icon: 'play' } : undefined, options?.share !== false)}
          <header class="rp-head">
            <h1>${reportHeading(bundle)}</h1>
            <ul class="meta" aria-label="Run">
              <li>${ledger.cases.length} ${ledger.cases.length === 1 ? 'case' : 'cases'}</li>
              ${length !== undefined ? html`<li>${clockIcon}<span class="sr">Took </span>${formatClock(length)}</li>` : ''}
              <li>
                ${bundle.device.kind === 'mobile' ? phoneIcon : desktopIcon}${deviceWords(bundle.device)}
              </li>
              ${browserItem(bundle)}
            </ul>
            ${promptBlock(spec.instructions)} ${filterBlock(bundle)}
          </header>
          ${
            ledger.error
              ? html`<div class="alert" role="note">
                  <strong>The run stopped early.</strong> ${ledger.error}
                </div>`
              : ended
                ? ''
                : html`<div class="alert" role="note">
                    <strong>In progress.</strong> This report shows the run so far.
                  </div>`
          }
          <main class="rp-main">
            <div class="rp-left">
              <div class="rp-sticky">
                ${playerBlock(bundle, views, spans, playable, options?.assetBaseUrl !== undefined)}
              </div>
            </div>
            <div class="rp-right">
              ${evaluationBlock(bundle, views)}
              <section class="cases" aria-label="Cases">
                ${views.map((view, i) => caseCard(view, i + 1, spans.get(view.entry.id), sessions, assets))}
              </section>
              <div class="after">
                ${
                  nextTests.length > 0
                    ? html`<section id="next" aria-labelledby="next-title">
                        <h2 id="next-title">What to test next</h2>
                        <p class="by">The agent's write-up</p>
                        <ol class="next">
                          ${nextTests.map((t) => html`<li>${t}</li>`)}
                        </ol>
                      </section>`
                    : ''
                }
                ${runDetails(bundle, assets, options?.assetBaseUrl !== undefined)}
                <footer class="foot">
                  <p>
                    Statuses decided by code in a real browser; write-up by the agent.
                    ${findings ? '' : 'The agent has not submitted a write-up for this run.'}
                  </p>
                </footer>
              </div>
            </div>
          </main>
          ${viewerDialog}
        </div>
      </body>
    </html> `;
  return page.value;
};

/**
 * The report module's renderer with these options for the report and the walkthrough, for an
 * engine on a host (Cloud: `{ assetBaseUrl, share: false }`, see `RenderOptions`).
 */
export const reportRendererHtml = (options: RenderOptions) =>
  Layer.succeed(ReportRenderer, {
    html: (bundle) => renderHtmlReport(bundle, options),
    walkthrough: (bundle) => renderWalkthrough(bundle, options),
    live: (page) => renderLivePage(page),
  });

/** The report module's renderer, for the engine to write a run's report: the local pages. */
export const ReportRendererHtml = reportRendererHtml({});
