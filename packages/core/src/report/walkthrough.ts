import { clampBox } from '../core/index.js';
import {
  type CaseEntry,
  type CaseStatus,
  type ReportBundle,
  runFiles,
  type Shot,
  type Step,
  type StepAction,
} from '../schema/index.js';
import {
  favicon,
  generatorMeta,
  html,
  icon,
  Markup,
  promptBlock,
  safeRelative,
  statusIcon,
  statusTag,
  textParts,
  webFonts,
} from './markup.js';
import {
  controlsBlock,
  PLAYER_JS,
  playableSessions,
  playerWindow,
  shapeStyle,
  share,
  toggleButton,
  videoFixPrompt,
} from './player.js';
import type { IconName } from './icons.js';
import { assetsOf, contentPolicy, type RenderOptions } from './assets.js';
import { topBar } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { styles } from './styles.js';
import {
  type CaseView,
  caseViews,
  checksNote,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
  reloads,
  stepParts,
  stepText,
  type StepView,
  statusLabel,
  urlAt,
  urlTimeline,
} from './view.js';

/*
 * The walkthrough: one player for the run's video, and under it (beside it, for a run on a phone)
 * the script: every step of every case in run order with its timecode. The step playing now is the
 * script's top row, highlighted; any timecode or row seeks the player there (switching to its
 * session's video), playing on if it was playing and staying paused if not. Cases that did not pass say why at the step that decided them, in
 * the report's words. Like the report it loads only its fonts from the network (Google Fonts) and
 * links the video by relative path.
 */

/**
 * How long around the moment a step's element was measured its box is drawn over the video, in
 * ms: a little before (the element was already there while the step waited on it) and after.
 * Outside this the page may have moved on, so no box is drawn.
 */
export const BOX_BEFORE_MS = 700;
export const BOX_AFTER_MS = 1200;

/** Seconds the cursor takes, at most, to glide to the next point the mouse pressed. */
export const GLIDE_S = 0.6;

/**
 * The page's one script, allowed by its hash in the Content Security Policy. On top of the shared
 * player (see `PLAYER_JS`), it tells the stage where it starts (`--wt-y` on the page, `--wt-top`
 * in the view) as the page scrolls or changes size, so the player and its controls fit on screen
 * together; it marks the step playing now (the last step of the video's session
 * whose time is at or before the player's) and makes it the script's top row (without motion when
 * the reader prefers less; the top row that shows, below the top bar and, on a narrow screen, the
 * pinned player and its fade, when the page has scrolled the script under them), draws the box of the element it acted on over the video while that was
 * measured, makes timecodes and rows seek (and switch session videos) instead of opening the file,
 * and, with "Skip inactive" on (remembered like the theme), jumps over the stretches where
 * nothing happened (`idleStretches`) while it plays.
 * "Expand" shows the whole script and makes the video smaller. Fullscreen takes the whole page
 * (`.wt`), not only the video; on a wide screen (a desktop) it never takes the browser's screen,
 * only lays the page out again (`.focus`, see `PLAYER_JS`): the top bar, the video as big as fits with its address over it and
 * the step playing now as a caption under it, and the controls; the prompt and the script are left
 * out. A session video that does not load
 * is remembered as broken on its own (see `PLAYER_JS`). Without script, timecodes open the video
 * file at their time, and every step reads in full contrast.
 *
 * Over the video it also draws, from each step's recorded action (`stepAction`) and only for the
 * session playing, what the mouse and keyboard did: a cursor that shows from the first point the
 * mouse pressed, glides to each next one (eased, over at most `GLIDE_S` before it) and rests
 * there, a ripple where and when it pressed, a ring in place of the step's box around a field
 * typed into (when that box shows: a fill records no time or element of its own), and a short
 * label of the action (the latest one that happened, else the one the cursor is gliding to; the
 * box's own label gives way to it; one whose time was not recorded is labelled while its step
 * plays, and has no cursor or ripple). A hover moves the mouse but records no point (see
 * `StepAction.atMs`), so from when its step starts (any hover step that ran, also one that failed
 * or was blocked, which may have moved the mouse all the same; its row's `data-hv`) the cursor is
 * hidden until the next point the mouse pressed, rather than shown where the mouse no longer is. All of it follows the player's time, so seeking or pausing
 * shows the state at that moment. With less motion preferred, the cursor jumps instead of gliding
 * and there is no ripple. A "Cursor" switch turns it off, remembered like the theme. Nothing is
 * added to the page under test or to the video. A link to a moment (`#t=`, see `PLAYER_JS`) opens
 * the player there, paused, with the step playing then marked.
 */
export const WALKTHROUGH_SCRIPT = `(()=>{${PLAYER_JS}
d.addEventListener('DOMContentLoaded',()=>{
  chrome();
  const stg=d.querySelector('.wt-stage');let fr=0;
  const fit=()=>{fr=0;if(!stg)return;const t=stg.getBoundingClientRect().top;stg.style.setProperty('--wt-top',Math.round(t)+'px');stg.style.setProperty('--wt-y',Math.round(t+scrollY)+'px')};
  const refit=()=>{if(!fr)fr=requestAnimationFrame(fit)};
  fit();addEventListener('resize',refit);addEventListener('load',refit);addEventListener('scroll',refit,{passive:true});d.addEventListener('fullscreenchange',refit);
  if(window.ResizeObserver)new ResizeObserver(refit).observe(d.body);
  const v=d.getElementById('wt-video');if(!v)return;
  const w=d.querySelector('.wt'),panel=d.getElementById('wt-script'),box=d.getElementById('wt-box'),cap=d.getElementById('wt-cap');
  const say=a=>{const x=a&&a.querySelector('.wt-text');cap.replaceChildren(...(x?[...x.childNodes].filter(n=>!(n instanceof Element&&n.classList.contains('wt-state'))).map(n=>n.cloneNode(true)):[]));cap.hidden=!x};
  const steps=[...d.querySelectorAll('.wt-step[data-t]')];
  const idle=[...d.querySelectorAll('.idle[data-a]')].map(e=>({s:e.closest('.track').dataset.s,a:Number(e.dataset.a),b:Number(e.dataset.b)}));
  const skipB=d.getElementById('wt-skip'),expB=d.getElementById('wt-expand');
  let on=null,skip=!!skipB,P=null;const sk='screw-bugs-skip';try{skip=skip&&localStorage.getItem(sk)!=='off'}catch(e){}if(skipB)skipB.setAttribute('aria-pressed',String(skip));
  w.classList.add('live');
  const hide=()=>{box.hidden=true};
  const geo=()=>{const vw=v.videoWidth,vh=v.videoHeight,cw=v.clientWidth,ch=v.clientHeight;if(!vw||!vh||!cw||!ch)return null;const s=Math.min(cw/vw,ch/vh);return{x:v.offsetLeft+(cw-vw*s)/2,y:v.offsetTop+(ch-vh*s)/2,w:vw*s,h:vh*s}};
  const put=(e,x,y,bw,bh)=>{e.style.left=x+'px';e.style.top=y+'px';if(bw!==undefined){e.style.width=bw+'px';e.style.height=bh+'px'}};
  const draw=(t,g)=>{if(P.down()!==null||!g||!on||!on.dataset.box||t<Number(on.dataset.b0)||t>Number(on.dataset.b1))return hide();const b=on.dataset.box.split(' ').map(Number);put(box,g.x+b[0]*g.w,g.y+b[1]*g.h,b[2]*g.w,b[3]*g.h);box.querySelector('span').textContent=on.dataset.label||'';box.hidden=false};
  const C=d.getElementById('wt-cursor'),R=d.getElementById('wt-ripple'),G=d.getElementById('wt-ring'),L=d.getElementById('wt-act'),T=d.getElementById('wt-cursor-on'),ck='screw-bugs-cursor';
  const nums=x=>x?x.split(' ').map(Number):null;
  const acts=[...d.querySelectorAll('.wt-step[data-act][data-s]')].map(e=>({s:e.dataset.s,at:e.dataset.at?Number(e.dataset.at):NaN,t0:Number(e.dataset.t),t1:Number(e.dataset.a1),b0:Number(e.dataset.b0),b1:Number(e.dataset.b1),k:e.dataset.act,p:nums(e.dataset.pt),b:nums(e.dataset.tb),l:e.dataset.al||''})).sort((a,b)=>(a.at>=0?a.at:a.t0)-(b.at>=0?b.at:b.t0));
  const hv=[...d.querySelectorAll('.wt-step[data-hv][data-s]')].map(e=>({s:e.dataset.s,t0:Number(e.dataset.t)}));
  let fon=true;try{fon=localStorage.getItem(ck)!=='off'}catch(e){}
  const fx=(t,g)=>{
    C.hidden=R.hidden=G.hidden=L.hidden=true;box.querySelector('span').hidden=false;
    if(!fon||P.down()!==null||!g)return;
    const m=still(),mine=acts.filter(a=>a.s===P.cur()),ptr=mine.filter(a=>a.p),xy=p=>[g.x+p[0]*g.w,g.y+p[1]*g.h];
    let i=-1;ptr.forEach((a,j)=>{if(a.at<=t)i=j});
    const a=ptr[i],n=ptr[i+1];let c=a?a.p:null;
    if(n&&a){const gw=Math.min(${GLIDE_S},n.at-a.at),q=gw>0?(t-n.at+gw)/gw:1;if(q>=0){const e=q<.5?4*q*q*q:1-Math.pow(2-2*q,3)/2;c=!m&&q<1?[a.p[0]+(n.p[0]-a.p[0])*e,a.p[1]+(n.p[1]-a.p[1])*e]:n.p}}
    if(a&&hv.some(x=>x.s===P.cur()&&x.t0>a.at&&x.t0<=t))c=null;
    if(c){const xy0=xy(c);put(C,xy0[0]-3,xy0[1]-2);C.hidden=false}
    if(a&&!m&&t-a.at<.6){const q=(t-a.at)/.6,xy1=xy(a.p);put(R,xy1[0],xy1[1]);R.style.transform='translate(-50%,-50%) scale('+(.35+q*1.3)+')';R.style.opacity=String(1-q);R.hidden=false}
    let f=null,l=null,u=null;
    for(const x of mine){if(x.k==='fill'&&x.b&&t>=x.b0&&t<=x.b1)f=x;if(x.k==='fill'||!(x.at>=0)?t>=x.t0&&t<=x.t1:t>=x.at&&t<=x.at+1.5)l=x;else if(!u&&x.p&&x.at>t&&x.at-t<=${GLIDE_S})u=x}
    l=l||u;
    if(f){const xy2=xy(f.b);put(G,xy2[0],xy2[1],f.b[2]*g.w,f.b[3]*g.h);G.hidden=false;box.hidden=true}
    if(l&&l.l){L.textContent=l.l;L.hidden=false;let x=g.x+10,y=g.y+10;if(l.p){const q=xy(l.p);x=q[0]+14;y=q[1]+20}else if(l.b){const q=xy(l.b);x=q[0];y=q[1]+l.b[3]*g.h+10}if(y+L.offsetHeight>g.y+g.h-4)y=l.b?g.y+l.b[1]*g.h-L.offsetHeight-10:g.y+g.h-L.offsetHeight-4;put(L,Math.max(g.x+4,Math.min(x,g.x+g.w-L.offsetWidth-4)),Math.max(g.y+4,y))}
    box.querySelector('span').hidden=!L.hidden;
  };
  const stage=d.querySelector('.wt-stage');
  const cover=()=>{let y=topEdge();if(stage&&getComputedStyle(stage).position==='sticky')y=Math.max(y,stage.getBoundingClientRect().bottom+16);return y};
  const anchor=a=>{const hid=Math.max(0,cover()-panel.getBoundingClientRect().top);panel.scrollTo({top:Math.max(0,a.offsetTop-6-hid),behavior:still()?'auto':'smooth'})};
  const tick=t=>{
    const cur=P.cur();
    if(skip&&!v.paused&&!v.seeking){const gap=idle.find(x=>x.s===cur&&t>=x.a&&t<x.b-0.05);if(gap){v.currentTime=gap.b;return}}
    let a=null;for(const s of steps){if(s.dataset.s===cur&&Number(s.dataset.t)<=t+0.02)a=s}
    if(a!==on){if(on){on.classList.remove('on');on.removeAttribute('aria-current');on.closest('.wt-case').classList.remove('on')}on=a;say(a);if(a){a.classList.add('on');a.setAttribute('aria-current','step');a.closest('.wt-case').classList.add('on');anchor(a)}}
    const g=geo();draw(t,g);fx(t,g);
  };
  P=player('wt',{tick,full:w,expand:true,inPage:()=>matchMedia('(min-width: 901px)').matches,broken:()=>{hide();fx(0,null);w.classList.remove('live')},fine:()=>{w.classList.add('live')}});
  if(T&&acts.length){T.checked=fon;T.closest('label').hidden=false;T.addEventListener('change',()=>{fon=T.checked;try{localStorage.setItem(ck,fon?'on':'off')}catch(e){}P.update()})}
  if(skipB)skipB.addEventListener('click',()=>{skip=!skip;skipB.setAttribute('aria-pressed',String(skip));try{localStorage.setItem(sk,skip?'on':'off')}catch(e){}});
  if(expB)expB.addEventListener('click',()=>{const x=w.classList.toggle('expanded');expB.setAttribute('aria-expanded',String(x));expB.querySelector('span').textContent=x?'Collapse':'Expand';P.update();if(on)anchor(on)});
  d.addEventListener('click',e=>{
    const t=e.target;if(!(t instanceof Element))return;
    const a=t.closest('a[data-t][data-s],.wt-step[data-t][data-s]');if(!a||!P.has(a.dataset.s))return;
    e.preventDefault();const fig=v.closest('.player');
    if(fig.getBoundingClientRect().bottom<topEdge())fig.scrollIntoView({block:'start',behavior:still()?'auto':'smooth'});
    P.load(a.dataset.s,Number(a.dataset.t),P.playing());
  });
  if(!P.jump())P.update();
});
})();`;

const scriptTag = new Markup(`<script>${WALKTHROUGH_SCRIPT}</script>`);

/**
 * As the report's: the video by relative path, one script by hash, and from the network only
 * Google Fonts' stylesheet and its fonts.
 */
export const WALKTHROUGH_CSP = contentPolicy(cspHash(WALKTHROUGH_SCRIPT));

/** The walkthrough's policy when its files load from `assetOrigin` (see `RenderOptions`). */
export const walkthroughCsp = (assetOrigin?: string): string =>
  contentPolicy(cspHash(WALKTHROUGH_SCRIPT), assetOrigin);

const walkthroughStyles = /* css */ `
.wt { max-width: 1440px; margin: 0 auto; padding-bottom: 56px; }
.wt > .prompt { margin-top: 8px; padding: 0 32px; }
.wt .alert { max-width: 760px; margin: 18px auto 0; padding: 12px 16px; border: 1px solid var(--fail); border-radius: 12px; background: var(--bg-2); overflow-wrap: anywhere; }
.wt .alert strong { color: var(--fail-text); }
.wt-main { display: grid; justify-items: center; gap: 28px; padding: 22px 32px 0; }
/* The player and its controls fit on screen together below where the stage starts (\`--wt-y\` on
   the page, set by the page's script; pinned on a phone, \`--wt-top\` in the view), as the
   report's player does (see its \`.rp-sticky\`): the player shrinks to what is left, its window
   at the recording's shape. \`--win-cap\` is the widest the window may be, \`--player-cap\` the
   tallest the player may be. */
.wt-stage { --fit-top: var(--wt-y, 160px); --fit-gap: 20px; --win-cap: 100cqw; width: min(932px, 100%); display: flex; flex-direction: column; max-height: calc(100dvh - var(--fit-top) - var(--fit-gap)); container-type: inline-size; }
.wt-stage > * { flex: none; }
.wt-stage > .player { flex: 0 1 auto; min-height: 0; height: calc((var(--win-cap) - var(--win-w)) / var(--arw, 1.6) + var(--win-h) + var(--player-pad, 0px)); max-height: var(--player-cap, none); container-type: size; }
.wt-stage > .player.broken { height: auto; container-type: normal; }
.wt-stage .window { width: min(var(--win-cap), calc((100cqh - var(--win-h)) * var(--arw, 1.6) + var(--win-w))); margin: 0 auto; }
.wt-stage .controls { width: min(810px, 100%); }
.device-mobile .wt-stage { --win-cap: min(360px, 100cqw); width: min(540px, 100%); }
.wt.expanded:not(:fullscreen, .focus) .wt-stage { --win-cap: min(640px, 100cqw, calc((50vh - 160px) * var(--arw, 1.6))); }
.device-mobile.wt.expanded:not(:fullscreen, .focus) .wt-stage { --win-cap: min(260px, 100cqw, calc((60vh - 200px) * var(--arw, .46) + var(--win-w))); }
.wt-notes { margin: 12px 0 0; padding: 0; list-style: none; font: var(--t-control); color: var(--muted); text-align: center; }
.wt-notes li { margin: 4px 0; overflow-wrap: anywhere; }
.wt-panel { width: min(708px, 100%); border: 1px solid var(--border); border-radius: 12px; background: var(--panel); padding: 12px 16px 0; }
.wt-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 0 10px; }
.wt-panel-head h2 { margin: 0; font: var(--t-small); color: var(--muted); }
.wt-expand { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px; border: 0; border-radius: 999px; background: var(--subtle); font: var(--t-control); color: var(--text); cursor: pointer; }
.wt-expand:hover { background: var(--subtle-hover); }
.wt-expand[aria-expanded="true"] .i-expand, .wt-expand:not([aria-expanded="true"]) .i-collapse { display: none; }
.wt-script { position: relative; list-style: none; margin: 0; padding: 0 0 8px; }
.wt.live .wt-script { max-height: 300px; overflow-y: auto; overscroll-behavior: contain; }
.wt:not(.live) .wt-expand { display: none; }
/* The script fades out at the bottom, and at the top once rows have scrolled away above (\`--wt-fade\`
   grows with the first 32 px scrolled, where the browser has scroll-driven animations; elsewhere the
   top stays a plain edge). The fade only follows the scroll, so it stays with less motion too. */
@property --wt-fade { syntax: "<length>"; inherits: false; initial-value: 0px; }
@keyframes wt-fade { to { --wt-fade: 32px; } }
.wt.live .wt-script { -webkit-mask-image: linear-gradient(to bottom, transparent, #000 var(--wt-fade), #000 62%, transparent); mask-image: linear-gradient(to bottom, transparent, #000 var(--wt-fade), #000 62%, transparent); }
@supports (animation-timeline: scroll()) {
  .wt.live .wt-script { animation: wt-fade linear both; animation-timeline: scroll(self); animation-range: 0 32px; }
  @media (prefers-reduced-motion: reduce) { .wt.live .wt-script { animation-name: wt-fade !important; animation-duration: auto !important; animation-fill-mode: both !important; animation-timeline: scroll(self) !important; animation-range: 0 32px !important; } }
}
.wt.live .wt-script::after { content: ""; display: block; height: 240px; }
.wt.expanded .wt-script { max-height: none; -webkit-mask-image: none; mask-image: none; }
.wt.expanded .wt-script::after { display: none; }
.wt-case { padding: 0; }
.wt-case-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 10px 0 2px; padding: 0 16px; font: var(--t-small); color: var(--muted); }
.wt-case:first-child .wt-case-head { margin-top: 0; }
.wt-case-head h3 { margin: 0; font: var(--t-small-strong); color: var(--muted); }
.wt-case-head .st { width: 16px; height: 16px; }
.wt-case-head .st svg { width: 11px; height: 11px; }
.case-n { font: var(--t-mono); }
.wt-case-note { margin: 2px 16px 6px; font: var(--t-small); color: var(--muted); }
.wt-steps { list-style: none; margin: 0; padding: 0; }
.wt-step { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 16px; align-items: center; min-height: 56px; padding: 8px 16px; border-radius: 10px; font: var(--t-body-lg); color: var(--text); }
.wt.live .wt-step { color: var(--muted); cursor: pointer; }
.wt.live .wt-step.on { background: var(--accent-subtle); color: var(--text); font: 500 16px/22px var(--sans); min-height: 60px; }
.wt-pill { justify-self: start; display: inline-block; min-width: 72px; text-align: center; font: var(--t-mono); padding: 6px 10px; border-radius: 999px; background: var(--subtle); color: var(--text); text-decoration: none; }
.wt.live .wt-pill { color: var(--muted); }
.wt.live .wt-step.on .wt-pill { background: var(--accent); color: var(--on-accent); font: var(--t-mono-strong); }
a.wt-pill:hover { background: var(--accent); color: var(--on-accent); }
.wt-pill.off { background: transparent; color: var(--muted); box-shadow: inset 0 0 0 1px var(--border); }
.wt-text { overflow-wrap: anywhere; }
.wt-text code { font-size: 12px; padding: 1px 5px; border-radius: 4px; background: var(--subtle); }
.wt-state { font: var(--t-small); color: var(--muted); margin-left: 6px; }
.wt-why { grid-column: 2; margin: 0; padding: 8px 12px; border-radius: 10px; background: var(--bg-2); color: var(--st); font: var(--t-control); overflow-wrap: anywhere; white-space: pre-wrap; display: flex; gap: 8px; align-items: flex-start; }
.wt-case-why { margin: 4px 16px 8px; }
.wt-why .tag { display: inline-flex; gap: 6px; align-items: center; flex: none; }
.wt-why .st { width: 18px; height: 18px; }
.wt-problems { width: min(708px, 100%); }
.wt-problems h2 { margin: 0 0 8px; font: var(--t-heading-sm); }
.wt-problems ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.wt-problems li { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: 10px; align-items: center; font: var(--t-body); }
.wt-problems .wt-pill { min-width: 64px; padding: 4px 8px; }
.wt-problems .why { overflow-wrap: anywhere; color: var(--muted); }
.wt-problems .why a { color: var(--text); }

/* What is drawn over the video: the step's box, the cursor, ripples, typing rings, labels. */
.wt-box { position: absolute; outline: 3px solid var(--mark-step); outline-offset: 3px; border-radius: 2px; box-shadow: 0 0 0 3px rgba(255, 255, 255, .85); pointer-events: none; }
.wt-box span { position: absolute; left: -2px; top: 100%; margin-top: 9px; font: 500 12px/1.4 var(--sans); color: #fff; background: var(--mark-step); padding: 1px 6px; border-radius: 3px; white-space: nowrap; }
.wt-cursor, .wt-ripple, .wt-ring, .wt-act { position: absolute; pointer-events: none; }
.wt-cursor { width: 22px; height: 22px; z-index: 4; filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, .5)); }
.wt-cursor svg { display: block; }
.wt-ripple { width: 44px; height: 44px; border-radius: 50%; border: 3px solid var(--mark-step); background: rgba(47, 111, 214, .22); z-index: 3; }
.wt-ring { border-radius: 4px; box-shadow: 0 0 0 3px var(--mark-step), 0 0 0 7px rgba(47, 111, 214, .28); z-index: 2; }
.wt-act { z-index: 5; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 12px/1.45 var(--sans); color: #fff; background: rgba(17, 17, 17, .88); padding: 3px 8px; border-radius: 4px; box-shadow: 0 1px 3px rgba(0, 0, 0, .3); }

/* The scrubber: a thin track, how far it has played in the text's color, and a round head. */
.wt .track { inset: 12px 0; border-radius: 2px; }
.wt .done, .wt .idle { border-radius: 2px; }
.wt .head { top: 7px; width: 14px; height: 14px; margin-left: -7px; border-radius: 50%; background: var(--bg); box-shadow: inset 0 0 0 2px var(--text); }

/* A run on a desktop, on a wide screen: the player and its controls on the left, the script
   beside them, as tall as they are (\`contain: size\`: the script scrolls in it, never makes it taller).
   Expanded, the script is below in full, as on a narrow screen. With room to spare, more air
   around the prompt. */
@media (min-width: 1100px) {
  .wt:not(.device-mobile):not(.expanded) .wt-main { grid-template-columns: minmax(0, 804px) minmax(0, 418px); justify-content: center; align-items: start; gap: 56px; }
  .wt:not(.device-mobile):not(.expanded) .wt-stage { width: 100%; }
  .wt:not(.device-mobile):not(.expanded) .wt-problems { grid-column: 1 / -1; justify-self: center; }
  .wt.live:not(.device-mobile):not(.expanded) .wt-panel { justify-self: stretch; align-self: stretch; width: auto; contain: size; display: flex; flex-direction: column; }
  .wt.live:not(.device-mobile):not(.expanded) .wt-script { flex: 1 1 auto; min-height: 0; max-height: none; }
}
@media (min-width: 1100px) and (min-height: 860px) {
  .wt > .prompt { margin-top: 64px; }
  .wt-main { padding-top: 80px; }
}

/* Fullscreen is the whole page: the top bar, the video in a dark card as big as fits, its address
   over it and the step playing now as a caption across its foot, then the controls. The prompt,
   the script and the notes stay out; the caption takes the place of the label by the cursor. On a
   wide screen it is \`.focus\`: the same layout in the browser's window, never its whole screen. */
.wt-cap { display: none; }
.wt:fullscreen { overflow: auto; }
.wt:is(:fullscreen, .focus) { padding-bottom: 0; background: var(--bg); }
.wt:is(:fullscreen, .focus) > .prompt, .wt:is(:fullscreen, .focus) :is(.alert, .wt-panel, .wt-problems, .wt-notes, .wt-act) { display: none !important; }
.wt:is(:fullscreen, .focus) .wt-main { display: block; padding: 0 24px; }
.wt:is(:fullscreen, .focus) .wt-stage { --fit-top: var(--wt-top, var(--bar)); --fit-gap: 20px; --win-cap: 100cqw; --win-h: 60px; --win-w: 2px; --player-pad: 0px; --player-cap: none; position: static; width: 100%; padding: 0; background: none; }
.wt:is(:fullscreen, .focus) .wt-stage::after { display: none; }
.wt:is(:fullscreen, .focus) .wt-stage .player { padding: 0; background: none; }
.wt:is(:fullscreen, .focus) .window { padding: 0 0 58px; border-radius: 12px; border-color: var(--video-edge); background: var(--video); box-shadow: none; }
.wt:is(:fullscreen, .focus) .screen { border-radius: 0; }
.wt:is(:fullscreen, .focus) .toolbar { position: absolute; top: 10px; left: 0; right: 0; z-index: 7; height: auto; margin: 0; padding: 0 12px; justify-content: center; border: 0; background: none; pointer-events: none; }
.wt:is(:fullscreen, .focus) .dots { display: none; }
.wt:is(:fullscreen, .focus) .url { position: static; transform: none; width: auto; max-width: min(420px, 70%); height: 24px; padding: 0 14px; border-radius: 999px; background: var(--subtle); }
.wt:is(:fullscreen, .focus) .url:has(span:empty) { visibility: hidden; }
.wt:is(:fullscreen, .focus) .wt-cap:not([hidden]) { display: block; position: absolute; left: 50%; bottom: 22px; z-index: 7; transform: translateX(-50%); max-width: min(720px, calc(100% - 32px)); margin: 0; padding: 12px 40px; border: 1px solid var(--caption-border); border-radius: 8px; background: var(--caption); color: var(--text); font: 400 16px/22px var(--sans); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.wt:is(:fullscreen, .focus) .wt-cap code { font-size: 12px; }
.wt-ico { display: none; }
.wt:is(:fullscreen, .focus) .wt-cap .wt-ico { display: inline-block; margin-right: 10px; vertical-align: -4px; color: var(--muted); }
.wt:is(:fullscreen, .focus) .wt-cap .wt-ico svg { display: block; }
.wt:is(:fullscreen, .focus) .player.broken .wt-cap { display: none; }
.wt:is(:fullscreen, .focus) .wt-stage .controls { width: min(810px, 100%); }
@media (max-width: 900px) {
  .wt:is(:fullscreen, .focus) .wt-main { padding: 0 12px; }
  .wt:is(:fullscreen, .focus) .wt-cap:not([hidden]) { bottom: 14px; padding: 8px 16px; font: var(--t-body); }
}

/* A run on a phone, on a wide screen: the phone and its controls on the left, the script beside. */
@media (min-width: 901px) {
  .device-mobile .wt-main { grid-template-columns: minmax(0, 540px) minmax(0, 516px); justify-content: center; align-items: center; gap: 64px; }
  .device-mobile .wt-problems { grid-column: 1 / -1; }
}
/* Phones: one column, the player pinned under the top bar while the script scrolls under it. */
@media (max-width: 900px) {
  .wt > .prompt { padding: 0 16px; }
  .wt > .prompt .prompt-text { -webkit-line-clamp: 1; line-clamp: 1; }
  .wt-main { padding: 12px 12px 0; gap: 16px; }
  .wt-stage { --fit-top: max(var(--wt-top, 0px), var(--bar)); --fit-gap: 0px; position: sticky; top: var(--bar); z-index: 2; width: 100%; padding: 8px 0 10px; background: var(--bg); }
  .wt-stage::after { content: ""; position: absolute; top: 100%; left: 0; right: 0; height: 16px; background: linear-gradient(var(--bg), transparent); pointer-events: none; }
  .wt-stage .window { box-shadow: none; }
  .device-mobile .wt-stage { width: 100%; }
  .device-mobile .wt-stage { --win-cap: min(224px, 100cqw); --player-pad: 20px; --player-cap: calc(44vh - 60px + var(--win-h) + var(--player-pad)); }
  .device-mobile .wt-stage .player { padding: 10px 0; border-radius: 14px; background: var(--subtle); }
  .device-mobile .wt-stage .window { box-shadow: var(--shadow); }
  .wt.expanded:not(:fullscreen, .focus) .wt-stage { --win-cap: 100cqw; --player-cap: calc(96px + var(--win-h)); }
  .device-mobile.wt.expanded:not(:fullscreen, .focus) .wt-stage { --win-cap: 120px; --player-cap: none; }
  .wt-stage .controls { gap: 8px; margin-top: 10px; }
  .wt-panel { padding: 10px 8px 0; }
  .wt-step { grid-template-columns: 64px minmax(0, 1fr); gap: 10px; min-height: 46px; padding: 6px 8px; font: var(--t-body); }
  .wt.live .wt-step.on { font: var(--t-heading-sm); }
  .wt-pill { min-width: 58px; padding: 6px; }
  .play, .full, .link { width: 44px; height: 44px; }
  .speed button { height: 38px; }
  .wt.live .wt-script { max-height: 48vh; }
}
`;

const sessionOf = (entry: CaseEntry) => entry.session ?? 1;

/** A timecode pill: a link that seeks the player (or opens the video at that time without it). */
const pill = (
  sessions: ReadonlyMap<number, string>,
  session: number,
  ms: number | undefined,
  label: string,
) => {
  if (ms === undefined) return html`<span class="wt-pill off" aria-hidden="true">–</span>`;
  const text = formatTimecode(ms);
  const src = sessions.get(session);
  if (src === undefined) return html`<span class="wt-pill off">${text}</span>`;
  const t = fragmentSeconds(ms);
  return html`<a
    class="wt-pill"
    href="${`${src}#t=${t}`}"
    data-s="${String(session)}"
    data-t="${t}"
    aria-label="${`Play from ${text}: ${label}`}"
    >${text}</a
  >`;
};

/** The mouse pointer drawn over the video; its tip is at (3, 2) of its 22 × 22 box. */
const cursorSvg = html`<div class="wt-cursor" id="wt-cursor" hidden>
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
    <path
      d="M3 2 L3 18.5 L7.2 14.6 L10 20.6 L12.9 19.3 L10.2 13.4 L16 13.4 Z"
      fill="#fff"
      stroke="#111"
      stroke-width="1.4"
      stroke-linejoin="round"
    />
  </svg>
</div>`;

const fraction = (n: number) => String(Math.round(Math.max(0, Math.min(1, n)) * 10_000) / 10_000);

/**
 * Where the element a step acted on was in the video, as shares of the frame, and when to draw
 * it. Only from the viewport screenshot taken at the step (which is what the video shows), and
 * only when its element was measured on it, and when (`targetAtMs`): the element Playwright
 * acted on, located the same way. Never for a full-page screenshot, which the video does not show.
 */
export const stepBox = (
  entry: CaseEntry,
  step: StepView,
): { readonly box: string; readonly from: number; readonly to: number } | undefined => {
  const timing = step.timing;
  if (timing === undefined) return undefined;
  const shot = (entry.shots ?? []).findLast(
    (s: Shot) =>
      s.kind === 'step' &&
      s.step === step.index &&
      !s.fullPage &&
      s.target !== undefined &&
      s.targetAtMs !== undefined &&
      s.width > 0 &&
      s.height > 0,
  );
  if (shot === undefined || shot.target === undefined || shot.targetAtMs === undefined)
    return undefined;
  const on = clampBox(shot.target, shot.width, shot.height);
  if (on === undefined) return undefined;
  // When the box was measured, not when the image was taken: reading the page's frames and
  // taking the image come after, and can take seconds. Older runs did not record it: no box.
  const at = shot.targetAtMs;
  const from = Math.max(timing.startMs, at - BOX_BEFORE_MS);
  const to = Math.max(at, Math.min(timing.endMs, at + BOX_AFTER_MS));
  return {
    box: [on.x / shot.width, on.y / shot.height, on.width / shot.width, on.height / shot.height]
      .map(fraction)
      .join(' '),
    from,
    to,
  };
};

/** An action's label over the video is cut to this many characters. */
export const ACTION_LABEL_MAX = 48;

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/**
 * What a step did, in a few words for over the video, such as `Click "Save"`, `Type "Ada"` or
 * `Press Enter`: the step's own wording (`stepParts`), with only the element's name or the value.
 */
export const actionLabel = (step: Step): string => {
  const parts = stepParts(step);
  const named = parts.filter((p) => p.kind !== 'text');
  const quoted = (i: number) => {
    const part = named.at(i);
    if (part === undefined) return undefined;
    return part.kind === 'value' ? `"${cut(part.text, ACTION_LABEL_MAX - 8)}"` : part.text;
  };
  const words = (() => {
    switch (step.action) {
      case 'click':
        return quoted(0) === undefined ? undefined : `Click ${quoted(0)}`;
      case 'hover':
        return quoted(0) === undefined ? undefined : `Hover ${quoted(0)}`;
      case 'fill':
        return step.value === ''
          ? quoted(0) === undefined
            ? undefined
            : `Clear ${quoted(0)}`
          : `Type ${quoted(-1)}`;
      case 'upload':
        return `Upload ${quoted(0)}`;
      case 'press':
        return `Press ${step.key}`;
      case 'reload':
        return 'Reload';
      default:
        return undefined;
    }
  })();
  return cut(words ?? stepText(step), ACTION_LABEL_MAX);
};

/**
 * An action drawn over the video, as data on its step for the page's script: when it happened
 * (`at`), and as shares of the viewport (which is what the video shows) where the mouse pressed
 * (`pt`, `x y`) and the element (`tb`, `x y width height`). An action whose input was not seen
 * has no time, and so no point: its label shows while its step plays. Nothing from older runs,
 * which did not record actions.
 */
export const stepAction = (
  action: StepAction | undefined,
): { readonly at?: string; readonly pt?: string; readonly tb?: string } | undefined => {
  if (action === undefined) return undefined;
  const view = action.viewport;
  const sized = view !== undefined && view.width > 0 && view.height > 0;
  const point =
    sized && action.point !== undefined
      ? `${fraction(action.point.x / view.width)} ${fraction(action.point.y / view.height)}`
      : undefined;
  const on =
    sized && action.target !== undefined
      ? clampBox(action.target, view.width, view.height)
      : undefined;
  const target =
    on === undefined || !sized
      ? undefined
      : [on.x / view.width, on.y / view.height, on.width / view.width, on.height / view.height]
          .map(fraction)
          .join(' ');
  // A point is drawn only at the time it was pressed.
  if (action.atMs === undefined) return target !== undefined ? { tb: target } : {};
  return {
    at: fragmentSeconds(action.atMs),
    ...(point !== undefined ? { pt: point } : {}),
    ...(target !== undefined ? { tb: target } : {}),
  };
};

const stepLabel = (step: StepView) => (step.index === 0 ? 'Opening page' : `Step ${step.index}`);

const notRun = { 'not-run': 'not run', unknown: '', done: '', decided: '' } as const;

/** Why the code gave a case its status (`status`: the code's, not one the agent gave). */
const why = (entry: CaseEntry, status: CaseStatus, extraClass = '') =>
  html`<p class="${`wt-why s-${status}${extraClass}`}">
    ${statusTag(status)}<span>${entry.reason}</span>
  </p>`;

/** The agent's verdict on a case its findings mark failed or passed, beside the code's result. */
const agentWhy = (view: CaseView) =>
  view.agentFailed !== undefined
    ? html`<p class="wt-why s-failed wt-case-why">
        ${statusTag('failed')}<span
          >Agent's verdict: ${view.agentFailed}
          <span class="wt-checked">(${checksNote(view.checkStatus)})</span></span
        >
      </p>`
    : html`<p class="wt-why s-passed wt-case-why">
        ${statusTag('passed')}<span
          >Passed by the agent's review: ${view.agentPassed ?? ''}
          <span class="wt-checked">(${checksNote(view.checkStatus)})</span></span
        >
      </p>`;

/**
 * The input a step gives the page, as an icon by its words in the fullscreen caption: a left
 * click, a pointer moved over something, typing, a key or the mouse wheel. Steps that only look
 * or wait have none.
 */
const stepIcon: Partial<Record<Step['action'], IconName>> = {
  click: 'mouse-left',
  hover: 'mouse-pointer-2',
  fill: 'text-cursor',
  press: 'keyboard',
  scroll: 'mouse',
};

const stepRow = (view: CaseView, step: StepView, sessions: ReadonlyMap<number, string>) => {
  const { entry } = view;
  const session = sessionOf(entry);
  const parts = stepParts(step.step);
  const plain = parts.map((p) => p.text).join('');
  const ms = step.timing?.startMs;
  const timed = ms !== undefined && sessions.has(session);
  const box = timed ? stepBox(entry, step) : undefined;
  const acted = timed ? stepAction(step.timing?.action) : undefined;
  // A fill or a hover records no element of its own (its input is not watched): its ring (a
  // fill's) and its label are placed by the step's box, when there is one, from the screenshot
  // taken at the step.
  const unwatched = step.timing?.action?.kind === 'fill' || step.timing?.action?.kind === 'hover';
  const action =
    acted !== undefined && acted.tb === undefined && unwatched && box
      ? { ...acted, tb: box.box }
      : acted;
  const decided = step.state === 'decided';
  const kind = stepIcon[step.step.action];
  return html`<li
    class="wt-step st-${step.state}${decided ? ` s-${view.checkStatus}` : ''}"
    id="${`wt-${entry.id}-${step.index}`}"
    ${timed ? html` data-s="${String(session)}" data-t="${fragmentSeconds(ms)}"` : ''}
    ${timed && step.step.action === 'hover' ? html` data-hv` : ''}
    ${
      box
        ? html` data-box="${box.box}" data-b0="${fragmentSeconds(box.from)}"
          data-b1="${fragmentSeconds(box.to)}" data-label="${stepLabel(step)}"`
        : ''
    }
    ${
      action && step.timing
        ? html` data-act="${step.timing.action?.kind ?? ''}"${action.at ? html` data-at="${action.at}"` : ''}
          data-a1="${fragmentSeconds(step.timing.endMs)}" data-al="${actionLabel(step.step)}"
          ${action.pt ? html` data-pt="${action.pt}"` : ''}${action.tb ? html` data-tb="${action.tb}"` : ''}`
        : ''
    }
  >
    ${pill(sessions, session, ms, plain)}
    <span class="wt-text"
      >${kind ? html`<span class="wt-ico">${icon(kind, { size: 20 })}</span>` : ''}${textParts(parts)}${
        step.implicit
          ? html` <span class="wt-state">(added: every case starts at the job URL)</span>`
          : ''
      }${notRun[step.state] ? html` <span class="wt-state">(${notRun[step.state]})</span>` : ''}</span
    >
    ${decided && entry.reason ? why(entry, view.checkStatus) : ''}
  </li>`;
};

/** Steps that only check the page, left out of the walkthrough's script, even one that decided its case. */
const checks: ReadonlySet<Step['action']> = new Set([
  'expectText',
  'expectNoText',
  'expectUrl',
  'expectLink',
]);

/**
 * The steps the walkthrough lists: what the run did. A case a check decided says why under its
 * title instead, and in the cases that did not pass.
 */
const scriptSteps = (view: CaseView): ReadonlyArray<StepView> =>
  view.steps.filter((s) => !checks.has(s.step.action));

const caseBlock = (view: CaseView, position: number, sessions: ReadonlyMap<number, string>) => {
  const { entry } = view;
  const session = sessionOf(entry);
  const steps = scriptSteps(view);
  const decidedShown = steps.some((s) => s.state === 'decided');
  const timedButNoVideo =
    view.steps.some((s) => s.timing !== undefined) && !sessions.has(session)
      ? html`<p class="wt-case-note">
          Session ${session} has no video, so these times cannot be played.
        </p>`
      : '';
  return html`<li class="wt-case s-${entry.status}" id="${`wt-${entry.id}`}">
    <div class="wt-case-head">
      <span class="case-n">${String(position).padStart(2, '0')}</span>
      ${statusIcon(entry.status)}
      <h3>${entry.title}</h3>
      <span class="${entry.status === 'passed' ? 'sr' : 'st-label'}"
        >${statusLabel[entry.status]}</span
      >
    </div>
    ${timedButNoVideo}${
      view.agentFailed !== undefined || view.agentPassed !== undefined ? agentWhy(view) : ''
    }${entry.reason && !decidedShown ? why(entry, view.checkStatus, ' wt-case-why') : ''}
    ${
      steps.length > 0
        ? html`<ol class="wt-steps">
            ${steps.map((step) => stepRow(view, step, sessions))}
          </ol>`
        : html`<p class="wt-case-note">No steps recorded for this case.</p>`
    }
  </li>`;
};

/** Cases that did not pass, each with a link to where it was decided. */
const problemsBlock = (views: ReadonlyArray<CaseView>, sessions: ReadonlyMap<number, string>) => {
  const failing = views.filter((v) => v.entry.status !== 'passed');
  if (failing.length === 0) return '';
  return html`<section class="wt-problems" aria-labelledby="wt-problems-title">
    <h2 id="wt-problems-title">Did not pass</h2>
    <ul>
      ${failing.map((view) => {
        const { entry } = view;
        const decided = view.steps.find((s) => s.state === 'decided');
        const ms = decided?.timing?.startMs ?? entry.startMs;
        const at =
          ms !== undefined && sessions.has(sessionOf(entry))
            ? pill(sessions, sessionOf(entry), ms, `where case ${entry.title} was decided`)
            : html`<a class="wt-pill off" href="${`#wt-${entry.id}`}"
                >${ms !== undefined ? formatTimecode(ms) : 'see'}</a
              >`;
        return html`<li class="s-${entry.status}">
          ${at}${statusTag(entry.status)}<span class="why"
            ><a href="${`#wt-${entry.id}`}">${entry.title}</a>${
              view.agentFailed !== undefined
                ? html`: agent's verdict: ${view.agentFailed} (${checksNote(view.checkStatus)})`
                : entry.reason
                  ? html`: ${entry.reason}`
                  : ''
            }</span
          >
        </li>`;
      })}
    </ul>
  </section>`;
};

/* Expand shows chevrons apart; Collapse, together (by `aria-expanded`). */
const expandIcon = html`${icon('chevrons-up-down', { size: 13, className: 'i-expand' })}${icon(
  'chevrons-down-up',
  { size: 13, className: 'i-collapse' },
)}`;

/**
 * The run's walkthrough as a self-contained page, written next to its `report.html`: inline CSS,
 * one inline script, and from the network only Geist and Geist Mono from Google Fonts (system
 * fonts offline). The video loads by relative path, or under `options.assetBaseUrl` (see
 * `RenderOptions`); with no options the page is exactly the local one. Code decides everything
 * on it, except that a case the agent's findings mark failed shows as failed, with the agent's
 * verdict labelled as its own; nothing else from the write-up is shown. Every piece of text from the job or the page is escaped.
 */
export const renderWalkthrough = (bundle: ReportBundle, options?: RenderOptions): string => {
  const { spec, ledger } = bundle;
  const assets = assetsOf(options);
  const views = caseViews(bundle);
  const playable = playableSessions(bundle, assets);
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const firstCase = ledger.cases.find((c) => sessions.has(sessionOf(c)) && c.startMs !== undefined);
  const first =
    playable.find((p) => p.number === (firstCase && sessionOf(firstCase))) ?? playable[0];
  const timed = ledger.cases.some((c) => (c.steps ?? []).length > 0);
  // A page, not a file to load: relative even with an asset base URL (see `assets.ts`).
  const report = safeRelative(bundle.files.html) ?? runFiles.html;
  const missingVideo = (ledger.sessions ?? []).filter((s) => s.videoProblem || !s.video);
  const actions = views.reduce((n, v) => n + scriptSteps(v).length, 0);
  const urls = urlTimeline(bundle, views);
  const idle = idleStretches(bundle);
  const overlay = html`<div class="wt-box" id="wt-box" hidden><span></span></div>
    <div class="wt-ring" id="wt-ring" hidden></div>
    <div class="wt-ripple" id="wt-ripple" hidden></div>
    ${cursorSvg}
    <span class="wt-act" id="wt-act" hidden></span>`;
  // The step playing now, under the video in fullscreen; the page's script copies its words in.
  const caption = html`<p class="wt-cap" id="wt-cap" hidden></p>`;
  const notes = html`${
    first !== undefined && !timed
      ? html`<li>This run recorded no step times, so the steps cannot be played from here.</li>`
      : ''
  }${
    first !== undefined
      ? missingVideo.map(
          (s) =>
            html`<li>
              Session ${s.number}: video missing or
              incomplete${s.videoProblem ? `: ${s.videoProblem}` : '.'}
            </li>`,
        )
      : ''
  }${
    playable.length > 1
      ? html`<li>
          ${playable.length} session videos; the player moves on to the next when one ends.
        </li>`
      : ''
  }`;
  const stage =
    first === undefined
      ? html`<p class="novideo" role="note">
          <strong>This run has no video</strong>, so the times below cannot be played. The steps and
          results are still listed.
        </p>`
      : html`${playerWindow({
          prefix: 'wt',
          sessions: playable,
          first,
          startMs: 0,
          urls,
          initialUrl: urlAt(urls, first.number, 0),
          reloads: reloads(bundle, views),
          overlay,
          below: caption,
          extraClass: 'wt-player',
          ...(options?.assetBaseUrl === undefined
            ? { fixPrompt: videoFixPrompt(bundle.jobId) }
            : {}),
        })}
        ${controlsBlock({
          prefix: 'wt',
          bundle,
          sessions: playable,
          progress: true,
          label: 'Seek in the recording',
          local: options?.assetBaseUrl === undefined,
          marks: (session, length) =>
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
          toggles: html`${idle.length > 0 ? toggleButton('wt-skip', html`Skip<span class="wide"> inactive</span>`, true) : ''}<label
              class="toggle"
              id="wt-cursor-toggle"
              hidden
              ><input type="checkbox" id="wt-cursor-on" checked /> Cursor</label
            >`,
        })}`;
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${generatorMeta(bundle)}
        <meta http-equiv="Content-Security-Policy" content="${walkthroughCsp(assets.origin)}" />
        ${favicon} ${webFonts}
        <title>${`Walkthrough · screw-bugs ${bundle.jobId}`}</title>
        <style>
          ${new Markup(styles + walkthroughStyles)}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`wt device-${bundle.device.kind}`}" style="${shapeStyle(bundle)}">
          ${topBar(bundle.startedAt, bundle.jobId, { href: report, name: 'Report', icon: 'file-text' }, options?.share !== false)}
          ${promptBlock(spec.instructions)}
          ${
            ledger.error
              ? html`<div class="alert" role="note">
                  <strong>The run stopped early.</strong> ${ledger.error}
                </div>`
              : ''
          }
          <main class="wt-main">
            <div class="wt-stage">
              ${stage}
              <ul class="wt-notes">
                ${notes}
              </ul>
            </div>
            <section class="wt-panel" aria-labelledby="wt-script-title">
              <div class="wt-panel-head">
                <h2 id="wt-script-title">
                  Script · ${actions} ${actions === 1 ? 'action' : 'actions'}
                </h2>
                <button
                  type="button"
                  class="wt-expand"
                  id="wt-expand"
                  aria-expanded="false"
                  aria-controls="wt-script"
                >
                  ${expandIcon}<span>Expand</span>
                </button>
              </div>
              <ol class="wt-script" id="wt-script">
                ${views.map((view, i) => caseBlock(view, i + 1, sessions))}
              </ol>
            </section>
            ${problemsBlock(views, sessions)}
          </main>
        </div>
      </body>
    </html> `;
  return page.value;
};
