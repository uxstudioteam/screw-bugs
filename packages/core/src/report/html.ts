import { Layer } from 'effect';
import { ReportRenderer, SESSION_NOTE } from '../core/index.js';
import { isWebUrl, type ReportBundle, runFiles } from '../schema/index.js';
import { type Assets, assetsOf, contentPolicy, type RenderOptions } from './assets.js';
import {
  favicon,
  generatorMeta,
  html,
  icon,
  Markup,
  safeRelative,
  statusIcon,
  textParts,
  type Value,
  webFonts,
} from './markup.js';
import {
  controlsBlock,
  type Playable,
  playedSteps,
  PLAYER_JS,
  playableSessions,
  playerWindow,
  shapeStyle,
  share,
  toggleButton,
  videoFixPrompt,
} from './player.js';
import { renderLivePage } from './live.js';
import { topBar } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { cardShot, evidenceShot, viewerShot } from './shots.js';
import { fullscreenStyles, styles } from './styles.js';
import { cursorToggle, overlayMarkup } from './overlay.js';
import {
  cardShots,
  type CaseShot,
  caseShots,
  type CaseSpan,
  caseSpans,
  type CaseView,
  caseViews,
  checksNote,
  browserWords,
  durationOf,
  evaluationOf,
  formatBytes,
  formatClock,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
  reloads,
  reportHeading,
  runMs,
  severityLabel,
  severityRank,
  type StepState,
  statusLabel,
  stepParts,
  uploadNotes,
  urlAt,
  urlTimeline,
  verdictOf,
  waitNote,
} from './view.js';
import { renderWalkthrough } from './walkthrough.js';

/*
 * The report: one page, one player. The player large on one side; on the other, the run's title,
 * what was asked and the run in a line, the verdict, then the issues (the agent's fixes with their
 * evidence side by side, and failed cases no fix names), what was not checked (cases that could
 * not finish, and areas no case covered), and one card per case under "Tests". Scrolling the cases
 * drives the player: the case at the reading line is the current one, and the player plays it (in
 * a loop only when the reader turns "Loop case" on; it is off at first). Statuses come from the ledger, except that the agent's
 * write-up may mark a case failed, or (where its submit allowed it) passed (`judgedCase`), which
 * the card labels as the agent's verdict beside the code's result; the write-up fills its own slots and is labelled as its own.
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
 * runs past the end of the case being looped starts the case again instead. A timecode seeks the player there, playing on only when it was playing (one in a case card, an issue or a case that could not finish makes its case current without scrolling the page).
 * Screenshots open in a modal viewer (its previous and next buttons only where there is one) that steps through the shots of their case or
 * issue (arrow
 * keys, Esc, focus back where it was). A screenshot that cannot load says so in its figure, as
 * before; errors can come before the script runs, so it also looks for images that already
 * failed. A screenshot is a button, never a link: it opens only in the viewer, never in a tab.
 * A link to a moment (`#t=`, see `PLAYER_JS`) opens the player there, paused, with the case at
 * that moment current and scrolled to at once (no smooth scroll); scrolling makes no other case
 * current, and so seeks nowhere else, until the reader scrolls, presses a key or points.
 * Over the video it draws what the mouse and keyboard did, as the walkthrough does, with a "Cursor"
 * switch (see `OVERLAY_JS`), from the steps' data in the `rp-steps` template, which also gives the
 * fullscreen caption.
 * Without script: the video has its own controls and timecodes open the video at their time.
 */
export const REPORT_SCRIPT = `(()=>{${PLAYER_JS}
const badImg=i=>{const f=i.closest('figure,.stack');if(!f||f.classList.contains('broken'))return;f.classList.add('broken');f.querySelectorAll('.unloaded').forEach(u=>u.removeAttribute('aria-hidden'))};
const scan=()=>d.querySelectorAll('figure img,.stack img').forEach(i=>{if(i.complete&&i.naturalWidth===0)badImg(i)});
d.addEventListener('error',e=>{const t=e.target;if(t instanceof Element&&t.matches('figure img,.stack img'))badImg(t)},true);
addEventListener('load',scan);
d.addEventListener('DOMContentLoaded',()=>{
  chrome();scan();
  const cards=[...d.querySelectorAll('.case[data-i]')],segs=[...d.querySelectorAll('.seg[data-case]')];
  const np=d.getElementById('rp-now'),loopB=d.getElementById('rp-loop'),skipB=d.getElementById('rp-skip'),dlg=d.getElementById('viewer');
  const idle=[...d.querySelectorAll('.idle[data-a]')].map(e=>({s:e.closest('.track').dataset.s,a:Number(e.dataset.a),b:Number(e.dataset.b)}));
  let skip=!!skipB;const sk='screw-bugs-skip';try{skip=skip&&localStorage.getItem(sk)!=='off'}catch(e){}if(skipB)skipB.setAttribute('aria-pressed',String(skip));
  const N=cards.length,dash=String.fromCharCode(8211);let cur=null,loop=false,lock=0,pin=false,lastT=0,P=null,sr=0,fs=null,said=null;
  const cap=d.getElementById('rp-cap'),caps=[...((d.getElementById('rp-steps')||{}).content||{children:[]}).children];
  const ov=d.getElementById('rp-video')?pointer('rp',{rows:caps,P:()=>P}):null;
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
  const toCard=(c,now)=>{if(fs)return;lock=Date.now()+700;const y=c.getBoundingClientRect().top+scrollY-line()+2;scrollTo({top:Math.max(0,y),behavior:now||still()?'auto':'smooth'})};
  const setCurrent=(c,seek,scroll)=>{
    if(!c)return;
    if(c!==cur){if(cur){cur.classList.remove('on');cur.removeAttribute('aria-current')}cur=c;c.classList.add('on');c.setAttribute('aria-current','true');segs.forEach(x=>x.classList.toggle('on',x.dataset.case===c.dataset.id));paintNow()}
    if(seek&&P){if(playable(c)){const a=span(c)[0];lastT=a;P.load(c.dataset.s,a,P.playing())}else P.none()}
    if(scroll)toCard(c);
  };
  const caseAt=(s,t)=>{let f=null;for(const c of shown()){if(timed(c)&&c.dataset.s===s){const x=span(c);if(t>=x[0]&&t<x[1])f=c}}return f};
  const onScroll=()=>{
    if(fs||pin||Date.now()<lock)return;const vis=shown();if(!vis.length)return;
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
    broken:()=>{paintNow();ov.fx(0,null)},fine:paintNow,full:d.querySelector('.rp'),inPage:()=>matchMedia('(min-width: 901px)').matches,
    mode:f=>{if(!f===!fs)return;if(f){fs={c:cur}}else{const was=fs;fs=null;if(cur&&cur!==was.c)toCard(cur)}requestAnimationFrame(fit)},
    tick:t=>{
      let a=null;for(const x of caps){if(x.dataset.s===P.cur()&&Number(x.dataset.t)<=t+0.02)a=x}if(a!==said){said=a;caption(cap,a)}ov.fx(t,ov.geo());
      if(!cur||P.down()!==null||P.v.seeking)return;const s=P.cur();
      const lp=loop&&timed(cur)&&cur.dataset.s===s,x=lp?span(cur):null;
      if(lp&&!P.v.paused&&t>=x[1]-0.03&&lastT<x[1]){lastT=x[0];P.v.currentTime=x[0];return}
      if(skip&&!P.v.paused){const gap=idle.find(g=>g.s===s&&t>=g.a&&t<g.b-0.05);if(gap){let to=gap.b;if(lp&&lastT<x[1]&&to>=x[1]-0.03)to=x[0];lastT=to;P.v.currentTime=to;return}}
      if(!loop){const c=caseAt(s,t);if(c&&c!==cur)setCurrent(c,false,true)}
      lastT=t;
    },
    seek:t=>{lastT=t;const c=caseAt(P.cur(),t);if(c&&c!==cur)setCurrent(c,false,true)},
    jump:(s,t)=>{const c=caseAt(s,t);pin=true;if(c){setCurrent(c,false,false);toCard(c,true)}lastT=t;P.load(s,t,false)},
    ended:()=>{
      if(!cur)return false;
      if(loop&&timed(cur)&&cur.dataset.s===P.cur()){P.load(P.cur(),span(cur)[0],true);return true}
      if(!loop){const later=shown().find(c=>timed(c)&&Number(c.dataset.s)>Number(P.cur())&&P.has(c.dataset.s));if(later){setCurrent(later,false,true);P.load(later.dataset.s,span(later)[0],true);return true}}
      return false;
    },
  });
  if(loopB)loopB.addEventListener('click',()=>{loop=!loop;loopB.setAttribute('aria-pressed',String(loop));paintNow()});
  if(skipB)skipB.addEventListener('click',()=>{skip=!skip;skipB.setAttribute('aria-pressed',String(skip));try{localStorage.setItem(sk,skip?'on':'off')}catch(e){}});
  let vCase=null,vIdx=0,opener=null;
  const q=s=>dlg.querySelector(s);
  const list=c=>{const t=c&&c.querySelector('template.shots');return t?[...t.content.children]:[]};
  const showShot=()=>{
    const l=list(vCase),f=l[vIdx];if(!f)return;
    const c=f.cloneNode(true),lg=c.querySelector('.mk-legend'),tm=c.querySelector('figcaption .tc');c.querySelectorAll('.mk-toggle').forEach(x=>x.remove());
    q('.v-body').replaceChildren(c);q('.v-legend').replaceChildren(...(lg?[lg]:[]));q('.v-time').replaceChildren(...(tm?[tm]:[]));
    const st=vCase.dataset.label;q('.v-st').textContent=st?st+', ':'';
    const h=vCase.querySelector('.case-go,.issue-title').cloneNode(true);h.querySelectorAll('.sr').forEach(x=>x.remove());
    q('.v-title').textContent=h.textContent.trim();
    q('.v-what').textContent=f.dataset.cap+(l.length>1?' ('+(vIdx+1)+' of '+l.length+')':'');
    const pv=q('.v-prev'),nx=q('.v-next'),was=d.activeElement;pv.hidden=vIdx===0;nx.hidden=vIdx>=l.length-1;if((was===pv&&pv.hidden)||(was===nx&&nx.hidden))(pv.hidden?nx.hidden?q('.v-close'):nx:pv).focus();scan();
  };
  if(dlg){
    q('.v-prev').addEventListener('click',()=>{if(vIdx>0){vIdx--;showShot()}});
    q('.v-next').addEventListener('click',()=>{if(vIdx<list(vCase).length-1){vIdx++;showShot()}});
    q('.v-close').addEventListener('click',()=>dlg.close());
    dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
    dlg.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'){e.preventDefault();q('.v-prev').click()}else if(e.key==='ArrowRight'){e.preventDefault();q('.v-next').click()}});
    dlg.addEventListener('close',()=>{q('.v-body').replaceChildren();q('.v-legend').replaceChildren();q('.v-time').replaceChildren();if(opener&&opener.isConnected)opener.focus()});
  }
  d.addEventListener('click',e=>{
    const t=e.target;if(!(t instanceof Element))return;
    const tc=t.closest('a.tc[data-t]');
    if(tc){if(!P||!P.has(tc.dataset.s))return;e.preventDefault();const s=tc.dataset.s,at=Number(tc.dataset.t),o=dlg&&dlg.open?vCase:null,c=caseAt(s,at)||tc.closest('.case')||(o&&o.matches('.case')?o:null);if(dlg&&dlg.open)dlg.close();if(c&&!c.hidden)setCurrent(c,false,!tc.closest('.case,.issue,.skip'));lastT=at;P.load(s,at,P.playing());return}
    const go=t.closest('a[href^="#case-"]');
    if(go){const c=d.getElementById(go.getAttribute('href').slice(1));if(!c||!c.matches('.case[data-i]'))return;e.preventDefault();toCard(c);setCurrent(c,true,false);return}
    const shot=t.closest('[data-shot]');
    if(shot&&dlg&&dlg.showModal){e.preventDefault();opener=shot;vCase=shot.closest('.case,.issue');vIdx=Number(shot.dataset.shot)||0;showShot();dlg.showModal();q('.v-close').focus();return}
    const c=t.closest('.case[data-i]');
    if(!c||t.closest('a,summary,details,input,label')||(t.closest('button')&&!t.closest('.case-go')))return;
    toCard(c);setCurrent(c,true,false);
  });
  const first=cards.find(c=>timed(c)&&(!P||P.has(c.dataset.s)))||cards[0];
  if(first){setCurrent(first,false,false);if(timed(first))lastT=span(first)[0]}
  if(P)P.jump();
  ['wheel','touchstart','keydown','pointerdown'].forEach(n=>addEventListener(n,()=>{pin=false},{passive:true,capture:true}));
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
.rp { max-width: 1440px; margin: 0 auto; padding-bottom: 96px; }
/* The summary: the run's title, how long it ran and its counts, then the verdict. */
.rp-head h1 { margin: 0; max-width: 440px; font: 700 32px/40px var(--sans); letter-spacing: -1px; color: var(--text); overflow-wrap: anywhere; }
.rp-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0 0; }
.chip.dur { height: 29px; padding: 0 13px; background: var(--chip); color: var(--text); }
.chip.dur .icon { width: 14px; height: 14px; color: var(--muted); }
.rp-meta .counts { font: italic 400 16px/20px var(--sans); letter-spacing: -0.3px; color: var(--muted); }
/* Geist has no italic face: these two lines may have theirs slanted by the browser. */
.rp-meta .counts, .ev .ev-case { font-synthesis: style; }
.verdict { margin: 24px 0 0; max-width: 410px; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow-wrap: anywhere; }
.alert { margin: 16px 0 0; padding: 12px 16px; border: 1px solid var(--fail); border-radius: 12px; background: var(--bg-2); color: var(--text); overflow-wrap: anywhere; }
.alert strong { color: var(--fail-text); }

/* The player gets the room: the side column is as narrow as the old report's (430px), so the video is as large on a desktop as it was there. */
.rp-main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 430px); gap: 42px; align-items: start; padding: 28px 32px 0; }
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
.nowplaying { display: flex; align-items: center; gap: 12px; min-height: 52px; margin: 16px 0 0; padding: 8px 14px; border: 1px solid var(--border); border-radius: 26px; background: var(--panel); }
.np-n { font: var(--t-mono); color: var(--muted); white-space: nowrap; }
.np-title { flex: 1; min-width: 0; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.np-chip { background: var(--accent-subtle); color: var(--text); }
.np-chip.none svg { display: none; }
.video-notes { margin: 12px 0 0; padding: 0; list-style: none; font: var(--t-control); color: var(--muted); }
.video-notes li { margin: 4px 0; overflow-wrap: anywhere; }

.by { margin: 6px 0 0; font: var(--t-mono); color: var(--header); }
/* The right column's sections, Issues and Tests: the looser two things are, the wider the gap. */
.block { margin-top: 64px; }
.block > h2 { display: flex; align-items: center; gap: 9px; margin: 0 0 16px; font: var(--t-section); letter-spacing: var(--ls-section); color: var(--text); }
/* A section's count: in brackets, at the heading's size, quieter than its name. */
.block > h2 .n { font-weight: 400; color: var(--muted); }
.issue-list { display: grid; gap: 16px; }
.issue { padding: 24px; border-radius: 16px; background: var(--card); scroll-margin-top: calc(var(--bar) + 20px); }
.issue-title { margin: 0; max-width: 381px; font: 700 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow-wrap: anywhere; }
.issue-why { margin: 12px 0 0; max-width: 381px; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--body-muted); overflow-wrap: anywhere; }
.issue-reason { margin: 12px 0 0; font: 400 16px/22px var(--sans); color: var(--fail-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.issue-by { margin: 4px 0 0; font: var(--t-small); color: var(--muted); }
/* An issue's evidence, under a divider: two columns, compared side by side (one alone takes the
   card's width, below). The screenshot that shows the bug sits on a red tile that reaches past it. */
.ev-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 25px; margin: 24px 0 0; padding-top: 24px; border-top: 1px solid var(--divider); align-items: start; }
.ev { margin: 0; container-type: inline-size; }
.ev .frame { width: 100%; border-radius: 6px; box-shadow: 0 0 0 1px var(--border); background: var(--bg); }
.ev.ev-red, .ev-grid .thumb.role-actual { margin: -12px; padding: 12px; border-radius: 11px; background: var(--fail-subtle); }
.ev.ev-red .frame { box-shadow: 0 0 0 2px var(--fail); }
.ev .frame:focus-visible { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.ev figcaption { display: grid; justify-items: start; margin-top: 8px; font: 400 12px/16px var(--sans); color: var(--muted); }
.ev .ev-time { margin-bottom: 8px; }
.ev-time .tc { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 11px; background: var(--bg); box-shadow: inset 0 0 0 1px var(--divider); color: var(--text); }
.ev .ev-cap { font: 600 12px/16px var(--sans); color: var(--ink); overflow-wrap: anywhere; }
.ev .ev-case { margin-top: 4px; font-style: italic; overflow-wrap: anywhere; }
.ev-grid .thumb.large { width: auto; }
/* A lone evidence screenshot takes the card's width, so its marked text stays readable; two stay
   side by side, to be compared. */
.ev-grid:not(.two) { grid-template-columns: minmax(0, 1fr); }
/* What I didn't check, in its fold: the cases that could not finish, then the areas not tested. */
.skip { padding: 0 0 12px; margin: 0 0 12px; border-bottom: 1px solid var(--subtle); }
.skip-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0; }
.skip-title .st { width: 20px; height: 20px; }
.skip-title strong { font-weight: 500; }
.skip .reason { margin: 6px 0 0 28px; }
.skip-links { margin: 6px 0 0 28px; font: var(--t-small); color: var(--muted); overflow-wrap: anywhere; }
.skip-links .k { font: var(--t-small-strong); margin-right: 4px; }
.skip-links a, .nt a { color: var(--muted); }
.skip-links a:hover, .nt a:hover { color: var(--text); }
.nt { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; font: var(--t-body); }
.nt li { padding: 0 0 10px; border-bottom: 1px solid var(--subtle); overflow-wrap: anywhere; }
.nt li:last-child { border-bottom: 0; padding-bottom: 0; }
.nt strong { display: block; font-weight: 500; color: var(--text); }
.nt .why { color: var(--muted); }
.nt .because { display: block; margin-top: 2px; font: var(--t-small); }

.cases { display: grid; gap: 16px; }
.cases > h2 { margin-bottom: 0; }
.case { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 16px; padding: 16px; border: 1px solid var(--subtle); border-radius: 12px; background: var(--bg); cursor: pointer; scroll-margin-top: 20px; transition: border-color var(--ease); }
.case:not(.on):hover { border-color: var(--border); }
.case.on { border-color: var(--accent-border); }
.case-body { min-width: 0; }
.case-head { display: flex; align-items: flex-start; gap: 13px; }
.case-head .st { margin-top: -1px; }
.case-body > .time { margin: 8px 0 0 35px; }
.case-more, .case > template { grid-column: 1 / -1; }
/* A case's screenshots as a pile: the one in front, another behind it, and how many more. A case
   that did not pass shows only the screenshot it stopped at, in a red frame. */
.stack { position: relative; display: block; width: 130px; height: 85px; margin: 4px 8px 0 0; padding: 0; border: 0; background: none; cursor: zoom-in; }
.stack img { position: absolute; right: 0; bottom: 0; width: 120px; height: 76px; object-fit: cover; object-position: top; border-radius: 5px; box-shadow: 0 0 0 1px var(--border), var(--shadow-thumb); background: var(--bg); }
.stack img.behind { right: 10px; bottom: 9px; box-shadow: 0 0 0 1px var(--border); }
.stack.st-actual { width: 124px; height: 79px; margin-right: 6px; }
.stack.st-actual img:not(.behind) { width: 124px; height: 79px; box-shadow: 0 0 0 2px var(--fail); }
.stack.st-actual img.behind, .stack.st-actual .stack-n { display: none; }
.stack:focus-visible { outline: none; }
.stack:focus-visible img:not(.behind) { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.stack-n { position: absolute; right: 5px; bottom: 4px; min-width: 32px; height: 23px; padding: 0 8px; border-radius: 12px; background: var(--more-bg); color: var(--text); font: 400 12px/23px var(--sans); text-align: center; box-shadow: 0 0 0 1px var(--more-border); }
.stack > .unloaded { display: none; }
/* A pile whose images cannot load says so in their place. */
.stack.broken { width: auto; height: auto; max-width: 130px; }
.stack.broken img, .stack.broken .stack-n { display: none; }
.stack.broken > .unloaded { display: block; padding: 8px 10px; border-radius: 6px; background: var(--subtle); font: var(--t-small); color: var(--text); }
.stack:hover img:not(.behind) { box-shadow: 0 0 0 1px var(--border-strong), 0 4px 10px rgba(0,0,0,.16); }
.stack.st-actual:hover img:not(.behind) { box-shadow: 0 0 0 2px var(--fail), 0 4px 10px rgba(0,0,0,.16); }
.case-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 16px/20px var(--sans); letter-spacing: -0.45px; color: var(--text); }
.case-go { all: unset; cursor: pointer; overflow-wrap: anywhere; }
.case-go:focus-visible { outline: 2px solid transparent; border-radius: 4px; box-shadow: var(--focus); }
.case-head .st-label { margin-left: 12px; font: 500 12px/16px var(--sans); letter-spacing: -0.2px; }
.time { flex: none; }
.case.on .time { background: var(--accent); color: var(--on-accent); font: var(--t-mono-strong); }
.eq { display: none; gap: 2px; align-items: flex-end; height: 10px; }
.case.on .eq { display: inline-flex; }
.eq i { width: 2px; height: 100%; background: currentColor; animation: eq 0.9s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: -.3s; } .eq i:nth-child(3) { animation-delay: -.6s; }
@keyframes eq { 0%, 100% { transform: scaleY(.3); } 50% { transform: scaleY(1); } }
.eq i { transform-origin: bottom; }
.chip.tc { display: inline-flex; padding: 0 10px; }
.agent-verdict { margin: 8px 0 0 35px; color: var(--st); font: var(--t-control); overflow-wrap: anywhere; }
.agent-verdict .k { font: var(--t-small-strong); margin-right: 6px; }
.agent-verdict .checked { display: block; margin-top: 2px; color: var(--muted); font: var(--t-small); }
.reason { margin: 8px 0 0 35px; max-width: 330px; color: var(--st); font: 400 12px/16px var(--sans); white-space: pre-wrap; overflow-wrap: anywhere; }
.thumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 12px 0 0 35px; }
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
.case-more { margin: 12px 0 0 35px; font: var(--t-body); cursor: auto; }
/* A collapsible: its chevron turns down when open. */
.case-more summary { display: flex; align-items: center; gap: 4px; list-style: none; cursor: pointer; color: var(--muted); font: 400 12px/16px var(--sans); width: fit-content; border-radius: 4px; }
.case-more summary::-webkit-details-marker { display: none; }
.case-more summary:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.case-more .chev { margin-left: -2px; transition: transform .2s ease; }
.case-more[open] .chev { transform: rotate(90deg); }
.case-more[open] summary { margin-bottom: 10px; }
/* Folds open and close by sliding their content's height and fading it, in CSS alone (the clip
   margin leaves room for focus rings at the edge); a browser
   without ::details-content or interpolate-size just opens them at once. */
.case-more, .fold { interpolate-size: allow-keywords; }
.case-more summary, .fold summary { transition: margin-bottom .3s cubic-bezier(.2, 0, 0, 1); }
.case-more::details-content, .fold::details-content { block-size: 0; overflow: clip; overflow-clip-margin: 4px; opacity: 0; transition: block-size .3s cubic-bezier(.2, 0, 0, 1), opacity .2s ease, content-visibility .3s allow-discrete; }
.case-more[open]::details-content, .fold[open]::details-content { block-size: auto; opacity: 1; }
@media (prefers-reduced-motion: reduce) { .case-more::details-content, .fold::details-content { transition: none; } }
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

/* The folds under the tests: What I didn't check, What to test next and Run details, 48 px rows
   between thin lines, each closed until opened. */
.after { margin-top: 64px; font: var(--t-body); }
.after h2 { margin: 0; font: 600 16px/20px var(--sans); letter-spacing: -0.3px; color: var(--text); }
.after h2 .n { font-weight: inherit; }
.fold { border-top: 1px solid var(--subtle); }
.fold:last-of-type { border-bottom: 1px solid var(--subtle); }
.fold summary { display: flex; align-items: center; gap: 6px; min-height: 48px; padding: 0 4px; list-style: none; cursor: pointer; border-radius: 4px; }
.fold summary::-webkit-details-marker { display: none; }
.fold summary:hover h2 { text-decoration: underline; text-underline-offset: 3px; }
.fold summary:focus-visible { outline: 2px solid transparent; box-shadow: var(--focus); }
.fold .chev { color: var(--text); transition: transform .2s ease; }
.fold[open] .chev { transform: rotate(90deg); }
.fold-body { padding: 0 4px 16px 26px; }
.next { margin: 0; padding-left: 20px; }
.next li { margin: 5px 0; overflow-wrap: anywhere; }
.details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 16px; margin: 0; }
.details dt { color: var(--muted); }
.details dd { margin: 0; overflow-wrap: anywhere; }
.state-errored { color: var(--fail-text); font-weight: 500; }
.details .file { font: var(--t-mono); }
.details p { margin: 10px 0 0; color: var(--muted); }
.asked { white-space: pre-wrap; }

/* The screenshot viewer, as screw-bugs Cloud's dialogs: a 24 px card with a faint ring over the
   page dimmed and blurred a little, springing in. The screenshot fills its top, with round
   buttons over it; under it the issue's or case's title and the legend of its marks. */
.viewer { width: min(1100px, calc(100vw - 32px)); max-width: none; max-height: calc(100dvh - 32px); padding: 0; border: 0; border-radius: 24px; background: var(--bg); color: var(--text); box-shadow: 0 25px 50px -12px rgba(0, 0, 0, .25), 0 0 0 1px color-mix(in srgb, var(--text) 8%, transparent); overflow: hidden; }
.viewer[open] { display: flex; flex-direction: column; animation: viewer-in .35s cubic-bezier(.22, 1, .36, 1); }
.viewer::backdrop { background: rgba(0, 0, 0, .3); -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }
.viewer[open]::backdrop { animation: scrim-in .2s ease-out; }
@keyframes viewer-in { from { opacity: 0; transform: translateY(12px) scale(.94); } }
@keyframes scrim-in { from { opacity: 0; } }
.v-stage { position: relative; flex: 1; min-height: 0; display: flex; background: var(--bg-2); }
.v-body { flex: 1; min-height: 0; overflow: auto; }
.v-body .vshot { margin: 0; }
.v-body .frame { background: var(--bg-2); }
.v-body figcaption { display: none; }
.v-btn { position: absolute; z-index: 1; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--bg); color: var(--text); box-shadow: 0 2px 8px rgba(0, 0, 0, .15); cursor: pointer; }
.v-btn:hover { background: var(--subtle); }
/* The top bar holds the close button, screw-bugs Cloud's dialog close: a 32 px round ghost button,
   muted until hovered. */
.v-top { display: flex; justify-content: flex-end; align-items: center; flex: none; height: 44px; padding: 0 8px; background: var(--bg); }
.v-close { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid transparent; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; }
.v-close:hover { background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text); }
.v-close:active { transform: translateY(1px); }
.v-prev, .v-next { top: 50%; margin-top: -22px; }
.v-prev { left: 16px; }
.v-next { right: 16px; }
.v-bar { padding: 24px 44px 28px; background: var(--bg); }
.v-cap { margin: 0; font: 700 24px/30px var(--sans); letter-spacing: -0.6px; color: var(--text); overflow-wrap: anywhere; }
.v-legend .mk-legend { margin: 12px 0 0; font: 400 16px/22px var(--sans); color: var(--muted); }
.v-legend .mk-legend li { align-items: center; }
/* The viewer shows every mark (no switch) and, under the legend, when the screenshot was taken:
   a timecode that plays the video from there. */
.v-time { margin: 12px 0 0; }
.v-time:empty { display: none; }
.v-time .tc { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 12px; }
@media (max-width: 640px) {
  .viewer { width: calc(100vw - 24px); border-radius: 20px; }
  .v-btn { width: 36px; height: 36px; }
  .v-prev, .v-next { margin-top: -18px; }
  .v-prev { left: 8px; }
  .v-next { right: 8px; }
  .v-bar { padding: 16px 20px 20px; }
  .v-cap { font: 700 16px/22px var(--sans); letter-spacing: -0.3px; }
  .v-legend .mk-legend { margin-top: 8px; font: 400 12px/16px var(--sans); }
}

@media (max-width: 900px) {
  .rp { padding-bottom: 48px; }
  .stack { width: 92px; height: 60px; margin: 0; }
  .stack img { width: 84px; height: 53px; }
  .stack img.behind { right: 8px; bottom: 7px; }
  .stack.st-actual, .stack.st-actual img:not(.behind) { width: 88px; height: 56px; }
  .stack-n { right: 4px; bottom: 3px; min-width: 28px; height: 19px; padding: 0 6px; font: 400 12px/19px var(--sans); }
  .rp-main { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 4px 0 0; }
  /* The player no wider than on a phone, centered: in a window wider than a phone, a full-width
     player would be pinned so tall that little room is left to read the cases under it. */
  .rp-sticky { max-width: 416px; margin: 0 auto; }
  /* The header and the player stay put; only what is under them scrolls, past a thin line. */
  .rp-left { position: sticky; top: var(--bar); z-index: 2; background: var(--bg); padding: 4px 12px 12px; border-bottom: 1px solid var(--subtle); }
  .rp-main { --fade: 0px; }
  .rp-right { margin-top: 0; padding: 24px 12px 0; }
  .rp-right::before, .rp-right::after { display: none; }
  /* Pinned with its padding under the top bar, the player about two fifths of the view high. */
  .rp-sticky { position: static; --stuck: calc(var(--bar) + 4px); --fit-gap: 12px; --player-cap: calc(42vh - var(--bar) / 2 + var(--win-h)); }
  .device-mobile .rp-sticky { --win-cap: min(180px, 100cqw); --player-cap: calc(30vh - var(--bar) / 2 + var(--win-h)); }
  .rp-sticky .window { box-shadow: none; }
  /* The case playing now on two lines: its number and title, then what is playing. */
  .nowplaying { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: center; gap: 4px 10px; min-height: 0; margin-top: 12px; padding: 10px 12px; border-radius: 10px; }
  .np-title { font: 400 16px/22px var(--sans); }
  .nowplaying .np-chip { grid-column: 2 / -1; justify-self: start; height: 20px; padding: 0 8px; }
  .video-notes { display: none; }
  .rp-head, .verdict, .block > h2, .after { padding-inline: 4px; }
  .rp-head h1 { font: 700 24px/30px var(--sans); letter-spacing: -0.3px; }
  .chip.dur { height: 24px; padding: 0 10px; }
  .verdict { max-width: none; font: 400 16px/22px var(--sans); }
  .block { margin-top: 48px; }
  .block > h2 { margin-bottom: 12px; font: 700 24px/30px var(--sans); }
  .block > h2 .st { width: 20px; height: 20px; }
  .issue-list, .cases { gap: 12px; }
  .issue { padding: 16px; border-radius: 12px; }
  .issue-why { margin-top: 8px; }
  .ev-grid { margin-top: 16px; padding-top: 16px; gap: 16px; }
  .ev.ev-red, .ev-grid .thumb.role-actual { margin: -8px; padding: 8px; border-radius: 10px; }
  .case { gap: 0 12px; }
  .case-head { gap: 8px; }
  .case-head .st { width: 20px; height: 20px; margin-top: 0; }
  .case-head h3 { letter-spacing: -0.3px; }
  .case-head .st-label { margin-left: 8px; }
  .case-body > .time, .reason, .agent-verdict, .thumbs { margin-left: 28px; }
  .case-more { margin-left: 28px; }
  .case-body > .time { height: 24px; }
  .reason { font: 400 12px/16px var(--sans); }
  .after { margin-top: 48px; padding-inline: 0; }
  /* The controls on one row, at the phone design's sizes. */
  .rp .line2 { flex-wrap: nowrap; justify-content: space-between; gap: 4px; }
  .rp .play, .rp .full, .rp .link { width: 32px; height: 32px; }
  .rp .speed button { min-width: 34px; height: 26px; }
  .rp .toggle { gap: 6px; }
  .rp .toggle .knob { width: 30px; height: 18px; }
  .rp .toggle .knob::after { width: 12px; height: 12px; }
  .rp .toggle[aria-pressed="true"] .knob::after { left: 15px; }
  .rp label.toggle input { width: 30px; height: 18px; }
  .rp label.toggle input::after { width: 12px; height: 12px; }
  .rp label.toggle input:checked::after { left: 15px; }
}
/* Narrower than the phone design, or with the "Cursor" switch too, the controls wrap rather than
   run off the screen. */
@media (max-width: 379px) {
  .rp .line2 { flex-wrap: wrap; justify-content: center; gap: 8px; }
}
@media (max-width: 900px) {
  .rp .line2:has(#rp-cursor-toggle:not([hidden])) { flex-wrap: wrap; justify-content: center; gap: 8px 12px; }
}
/* Between a small window and the two columns, the cases as wide as the player, so their lines do
   not run across the whole window; narrower windows give them all of their width. */
@media (min-width: 641px) and (max-width: 900px) {
  .rp-right { max-width: 440px; margin: 0 auto; }
}
/* Fullscreen (see the shared \`.fs\` styles) is the player alone: the cases, the case playing now
   and the video notes stay out, the caption under the video saying the step playing now. */
.rp:is(:fullscreen, .focus) :is(.rp-right, .nowplaying, .video-notes) { display: none !important; }
.rp:is(:fullscreen, .focus) .rp-left { position: static; padding: 0; border: 0; background: none; }
.rp-sticky { --fs-top: var(--rp-top); }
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
const loopIcon = icon('refresh-cw', { size: 14, strokeWidth: 2.25 });

/** The time chip of a case: `0:05–0:12`, its playing marker, or nothing without times. */
const timeChip = (span: CaseSpan | undefined) =>
  span === undefined
    ? ''
    : html`<span class="chip time"
        ><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span
        ><span class="sr">Plays </span>${formatClock(span.startMs)}–${formatClock(span.endMs)}</span
      >`;

/**
 * A pile of a case's screenshots for its card: in front the first one taken (for a case that did
 * not pass, the one it stopped at), with the next one behind it and the count of the rest. It
 * opens the viewer at the one in front.
 */
const shotStack = (view: CaseView, shots: ReadonlyArray<CaseShot>, assets: Assets) => {
  const actual = shots.findIndex((s) => s.role === 'actual');
  const front = actual >= 0 ? actual : 0;
  const top = shots[front];
  const file = top === undefined ? undefined : safeRelative(top.shot.path);
  if (top === undefined || file === undefined) return '';
  const behind = shots.find((s, i) => i !== front && safeRelative(s.shot.path) !== undefined);
  const behindFile = behind === undefined ? undefined : safeRelative(behind.shot.path);
  const more = shots.length - 1;
  return html`<button
    type="button"
    class="${`stack${top.role === 'actual' ? ' st-actual' : ''}`}"
    data-shot="${String(front)}"
    aria-label="${`${shots.length} ${shots.length === 1 ? 'screenshot' : 'screenshots'} of ${view.entry.title}`}"
  >
    ${behindFile ? html`<img class="behind" src="${assets.url(behindFile)}" alt="" loading="lazy" />` : ''}<img
      src="${assets.url(file)}"
      alt=""
      loading="lazy"
    /><span class="unloaded" aria-hidden="true">Screenshots didn't load</span>${
      more > 0 ? html`<span class="stack-n" aria-hidden="true">+${more}</span>` : ''
    }
  </button>`;
};

/** The screenshots the viewer steps through for a card, in order, as a template. */
const shotTemplate = (
  shots: ReadonlyArray<CaseShot>,
  sessions: ReadonlyMap<number, string>,
  session: number,
  assets: Assets,
) =>
  html`<template class="shots"
    >${shots.map((s) =>
      viewerShot(
        s,
        s.shot.shot?.atMs !== undefined ? timecode(sessions, session, s.shot.shot.atMs) : '',
        assets,
      ),
    )}</template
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
    <div class="case-body">
      <div class="case-head">
        ${statusIcon(entry.status)}
        <h3>
          <button type="button" class="case-go">${entry.title}</button
          ><span class="${entry.status === 'passed' ? 'sr' : 'st-label'}"
            ><span class="sr">: </span>${statusLabel[entry.status]}</span
          >
        </h3>
      </div>
      ${timeChip(span)}
      ${
        view.agentFailed !== undefined
          ? html`<p class="agent-verdict">
              <span class="k">Agent's verdict</span>${view.agentFailed}
              <span class="checked">${checksNote(view.checkStatus)}</span>
            </p>`
          : view.agentPassed !== undefined
            ? html`<p class="agent-verdict">
                <span class="k">Passed by the agent's review</span>${view.agentPassed}
                <span class="checked"
                  >${checksNote(view.checkStatus)}${entry.reason ? `: ${entry.reason}` : ''}</span
                >
              </p>`
            : ''
      }
      ${entry.reason && view.agentPassed === undefined ? html`<p class="reason">${entry.reason}</p>` : ''}
    </div>
    ${shotStack(view, shots, assets)}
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
    ${shotTemplate(shots, sessions, session, assets)}
  </article>`;
};

/** A link that plays a case's part of the video, as `0:13–0:19`, or the times alone. */
const spanLink = (span: CaseSpan | undefined, sessions: ReadonlyMap<number, string>) => {
  if (span === undefined) return '';
  const text = `${formatClock(span.startMs)}–${formatClock(span.endMs)}`;
  const src = sessions.get(span.session);
  if (src === undefined) return html`<span class="chip time">${text}</span>`;
  const t = fragmentSeconds(span.startMs);
  return html`<a
    class="chip time tc"
    href="${`${src}#t=${t}`}"
    data-s="${String(span.session)}"
    data-t="${t}"
    aria-label="${`Play the video from ${text}`}"
    >${text}</a
  >`;
};

/** Where in the run a screenshot is: its case, and the shot as that case lists it. */
interface ShotHome {
  readonly view: CaseView;
  readonly shot: CaseShot;
}

const shotHomes = (views: ReadonlyArray<CaseView>): ReadonlyMap<string, ShotHome> =>
  new Map(
    views.flatMap((view) =>
      caseShots(view).flatMap((shot) =>
        shot.shot.shot === undefined ? [] : [[shot.shot.shot.id, { view, shot }] as const],
      ),
    ),
  );

/** When a screenshot was taken, as a timecode that plays the video from there; none without a time. */
const shotTime = (home: ShotHome, sessions: ReadonlyMap<number, string>) => {
  const at = home.shot.shot.shot?.atMs;
  return at === undefined ? undefined : timecode(sessions, home.view.entry.session ?? 1, at);
};

/** The viewer's shots of an issue, in the order its figures show them. */
const homeTemplate = (
  homes: ReadonlyArray<ShotHome>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) =>
  html`<template class="shots"
    >${homes.map((h) =>
      viewerShot(
        h.shot,
        h.shot.shot.shot?.atMs !== undefined
          ? timecode(sessions, h.view.entry.session ?? 1, h.shot.shot.shot.atMs)
          : '',
        assets,
      ),
    )}</template
  >`;

/**
 * One issue per fix in the agent's write-up (most severe first, numbered in that order), then one
 * per failed case no fix names. A fix shows its evidence side by side: the screenshots the agent marked for it, from any
 * case, in the order it gave them, each zoomed in on those marks with every other mark on it
 * drawn too; without evidence, the Actual and Expected (or marked) screenshots of its cases. A
 * failed case shows its reason and its Expected and Actual.
 */
const issuesBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) => {
  const fixes = bundle.findings?.fixes ?? [];
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  const homes = shotHomes(views);
  const named = new Set(fixes.flatMap((f) => f.caseIds));
  const order = fixes
    .map((fix, i) => ({ fix, i }))
    .toSorted((a, b) => severityRank(a.fix.severity) - severityRank(b.fix.severity));
  const fixCards = order.map(({ fix, i }) => {
    const given = [...new Set((fix.evidence ?? []).map((e) => e.shot))];
    const evidence = given.flatMap((id) => {
      const home = homes.get(id);
      return home !== undefined && home.shot.shot.marks.some((m) => m.fixes?.includes(i))
        ? [home]
        : [];
    });
    const fallback =
      evidence.length > 0
        ? []
        : fix.caseIds
            .flatMap((id) => {
              const view = byId.get(id);
              if (view === undefined) return [];
              const { large } = cardShots(caseShots(view));
              return large.map((shot) => ({ view, shot }));
            })
            .slice(0, 2);
    const shown = evidence.length > 0 ? evidence : fallback;
    const figures =
      evidence.length > 0
        ? evidence.map((h, n) =>
            evidenceShot({
              shot: h.shot,
              fix: i,
              n,
              caseTitle: h.view.entry.title,
              note: fix.evidence?.find((e) => e.shot === h.shot.shot.shot?.id && e.note)?.note,
              time: shotTime(h, sessions),
              assets,
            }),
          )
        : fallback.map((h, n) => cardShot(h.view, h.shot, n, true, assets));
    return (n: number) =>
      html`<article class="issue" id="${`issue-${i + 1}`}">
        <h3 class="issue-title">
          ${n}. ${fix.title}<span class="sr"> (${severityLabel[fix.severity]})</span>
        </h3>
        <p class="issue-why">${fix.why}</p>
        ${
          figures.length > 0
            ? html`<div class="${`ev-grid${figures.length > 1 ? ' two' : ''}`}">${figures}</div>`
            : ''
        }
        ${homeTemplate(shown, sessions, assets)}
      </article>`;
  });
  const caseCards = views
    .filter((v) => v.entry.status === 'failed' && !named.has(v.entry.id))
    .map((view) => {
      const shots = caseShots(view);
      const { large } = cardShots(shots);
      const reason = view.agentFailed ?? view.entry.reason;
      return (n: number) =>
        html`<article class="issue" id="${`issue-${view.entry.id}`}">
          <h3 class="issue-title">${n}. ${view.entry.title}</h3>
          ${reason ? html`<p class="issue-reason">${reason}</p>` : ''}
          ${
            view.agentFailed !== undefined
              ? html`<p class="issue-by">Agent's verdict · ${checksNote(view.checkStatus)}</p>`
              : ''
          }
          ${
            large.length > 0
              ? html`<div class="${`ev-grid${large.length > 1 ? ' two' : ''}`}">
                  ${large.map((s) => cardShot(view, s, shots.indexOf(s), true, assets))}
                </div>`
              : ''
          }
          ${shotTemplate(shots, sessions, view.entry.session ?? 1, assets)}
        </article>`;
    });
  const all = [...fixCards, ...caseCards].map((card, n) => card(n + 1));
  return all.length === 0
    ? ''
    : html`<section class="block" id="issues" aria-labelledby="issues-title">
        <h2 id="issues-title">
          ${statusIcon('failed')}<span>Issues <span class="n">(${all.length})</span></span>
        </h2>
        <div class="issue-list">${all}</div>
      </section>`;
};

/**
 * What the run did not check: the cases that could not finish (blocked or not verified), with
 * why, and the areas the agent says no case covered, each linked to the case that left it out.
 */
const uncheckedBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  sessions: ReadonlyMap<number, string>,
) => {
  const stopped = views.filter(
    (v) => v.entry.status === 'blocked' || v.entry.status === 'not_verified',
  );
  const notTested = bundle.findings?.notTested ?? [];
  if (stopped.length === 0 && notTested.length === 0) return '';
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  return html`<details class="fold" id="not-tested">
    <summary>
      ${chevron}
      <h2 id="unchecked-title">
        What I didn't check <span class="n">(${stopped.length + notTested.length})</span>
      </h2>
    </summary>
    <div class="fold-body">
      ${stopped.map((view) => {
        const left = notTested.filter((n) => n.caseId === view.entry.id);
        return html`<div class="skip" id="${`skip-${view.entry.id}`}">
          <p class="skip-title">
            ${statusIcon(view.entry.status)}<strong>${view.entry.title}</strong
            ><span class="st-label"
              ><span class="sr">: </span>${statusLabel[view.entry.status]}</span
            >
            ${spanLink(spans.get(view.entry.id), sessions)}
          </p>
          ${view.entry.reason ? html`<p class="reason">${view.entry.reason}</p>` : ''}
          <p class="skip-links">
            ${left.map((n) => html`<span class="k">Left untested</span> ${n.what} · `)}<a
              href="${`#${caseAnchor(view.entry.id)}`}"
              >Steps and details</a
            >
          </p>
        </div>`;
      })}
      ${
        notTested.length > 0
          ? html`<ul class="nt">
              ${notTested.map((item) => {
                const view = item.caseId === undefined ? undefined : byId.get(item.caseId);
                return html`<li>
                  <strong>${item.what}</strong> <span class="why">${item.why}</span>${
                    view
                      ? html` <a class="because" href="${`#${caseAnchor(view.entry.id)}`}"
                          >Because “${view.entry.title}” did not finish</a
                        >`
                      : ''
                  }
                </li>`;
              })}
            </ul>`
          : ''
      }
    </div>
  </details>`;
};

/** The verdict: the agent's headline, else the code's counts. */
const verdictBlock = (bundle: ReportBundle) =>
  html`<p class="verdict" id="verdict">${evaluationOf(bundle).verdict}</p>`;

/**
 * `; 2 marked failed by the agent's review`, `; 1 marked passed by the agent's review`, or both,
 * when its findings mark any case failed or passed.
 */
const agentFailedNote = (views: ReadonlyArray<CaseView>): string => {
  const failed = views.filter((v) => v.agentFailed !== undefined).length;
  const passed = views.filter((v) => v.agentPassed !== undefined).length;
  return [
    ...(failed > 0 ? [`; ${failed} marked failed by the agent's review`] : []),
    ...(passed > 0 ? [`; ${passed} marked passed by the agent's review`] : []),
  ].join('');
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
      reloads: reloads(bundle, views),
      none: html`<strong>This case has no video</strong>, so it cannot be played. Its result and
        screenshots are in its card.`,
      // The step playing now, under the video in fullscreen; the page's script copies its words in.
      below: html`<p class="fs-cap" id="rp-cap" hidden></p>`,
      overlay: overlayMarkup('rp'),
      ...(hosted ? {} : { fixPrompt: videoFixPrompt(bundle.jobId) }),
    })}
    ${controlsBlock({
      prefix: 'rp',
      bundle,
      sessions: playable,
      progress: false,
      label: 'Seek in the recording; each segment is a case',
      local: !hosted,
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
      }${cursorToggle('rp')}`,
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
    ${playedSteps('rp', views, sessions)} ${notes}`;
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
const chevron = icon('chevron-right', { size: 16, className: 'chev' });

/** The browser the run used, as Run details names it; nothing for a run that recorded none. */
const browserDetail = (bundle: ReportBundle) => {
  const words = browserWords(bundle.browser);
  return words === undefined ? '' : detail('Browser', words.text);
};

const runDetails = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  assets: Assets,
  hosted: boolean,
) => {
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
  return html`<details class="fold details" id="details">
    <summary>
      ${chevron}
      <h2 id="details-title">Run details</h2>
    </summary>
    <div class="fold-body">
      <dl>
        ${detail('Checks', html`${summary.text}${summary.derived ? html` <span class="note">(summarized from case titles)</span>` : ''}`)}
        ${detail('Target', isWebUrl(spec.url) ? html`<a href="${spec.url}" rel="noopener noreferrer">${spec.url}</a>` : spec.url)}
        ${detail(
          'Job',
          html`<code>${bundle.jobId}</code> ·
            <span class="state state-${ledger.state}">${ledger.state.replaceAll('_', ' ')}</span>`,
        )}
        ${spec.instructions?.trim() ? detail('Asked', html`<span class="asked">${spec.instructions.trim()}</span>`) : ''}
        ${detail('Device', bundle.device.label)} ${browserDetail(bundle)}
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
      <p>
        Statuses decided by code in a real
        browser${agentFailedNote(views)}${
          bundle.findings
            ? "; the verdict, issues and areas not tested are the agent's write-up."
            : '. The agent has not submitted a write-up for this run.'
        }
      </p>
    </div>
  </details>`;
};

const viewerDialog = html`<dialog class="viewer" id="viewer" aria-labelledby="viewer-cap">
  <div class="v-top">
    <button type="button" class="v-close" aria-label="Close">${icon('x', { size: 16 })}</button>
  </div>
  <div class="v-stage">
    <div class="v-body"></div>
    <button type="button" class="v-btn v-prev" aria-label="Previous screenshot">
      ${icon('chevron-left', { size: 18 })}
    </button>
    <button type="button" class="v-btn v-next" aria-label="Next screenshot">
      ${icon('chevron-right', { size: 18 })}
    </button>
  </div>
  <div class="v-bar">
    <p class="v-cap" id="viewer-cap">
      <span class="v-title"></span
      ><span class="sr">: <span class="v-st"></span><span class="v-what"></span></span>
    </p>
    <div class="v-legend"></div>
    <p class="v-time"></p>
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
  const { ledger, findings } = bundle;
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
          ${new Markup(styles + reportStyles + fullscreenStyles)}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`rp fs device-${bundle.device.kind}`}" style="${shapeStyle(bundle)}">
          ${topBar(bundle.startedAt, bundle.jobId, walkthrough ? { href: walkthrough, name: 'Walkthrough', icon: 'play' } : undefined, options?.share !== false, 'lean')}
          <main class="rp-main fs-main">
            <div class="rp-left">
              <div class="rp-sticky fs-stage">
                ${playerBlock(bundle, views, spans, playable, options?.assetBaseUrl !== undefined)}
              </div>
            </div>
            <div class="rp-right">
              <header class="rp-head">
                <h1>${reportHeading(bundle)}</h1>
                <p class="rp-meta">
                  ${
                    length !== undefined
                      ? html`<span class="chip dur"
                          >${clockIcon}<span class="sr">Took </span>${formatClock(length)}</span
                        >`
                      : ''
                  }<span class="counts">${evaluationOf(bundle).counts}</span>
                </p>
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
              ${verdictBlock(bundle)} ${issuesBlock(bundle, views, spans, sessions, assets)}
              <section class="block cases" id="tests" aria-labelledby="tests-title">
                <h2 id="tests-title">Tests <span class="n">(${views.length})</span></h2>
                ${views.map((view, i) => caseCard(view, i + 1, spans.get(view.entry.id), sessions, assets))}
              </section>
              <div class="after">
                ${uncheckedBlock(bundle, views, spans, sessions)}
                ${
                  nextTests.length > 0
                    ? html`<details class="fold" id="next">
                        <summary>
                          ${chevron}
                          <h2 id="next-title">What to test next</h2>
                        </summary>
                        <div class="fold-body">
                          <ol class="next">
                            ${nextTests.map((t) => html`<li>${t}</li>`)}
                          </ol>
                        </div>
                      </details>`
                    : ''
                }
                ${runDetails(bundle, views, assets, options?.assetBaseUrl !== undefined)}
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
