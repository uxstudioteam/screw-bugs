import {
  askedOf,
  type CaseEntry,
  type CaseStatus,
  type ReportBundle,
  runFiles,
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
  captionIcon,
  controlsBlock,
  PLAYER_JS,
  scriptSteps,
  playableSessions,
  playerWindow,
  shapeStyle,
  share,
  toggleButton,
  videoFixPrompt,
} from './player.js';
import {
  assetsOf,
  contentPolicy,
  DEFAULT_FEEDBACK_ORIGIN,
  feedbackOf,
  type RenderOptions,
} from './assets.js';
import { feedbackMarkup, feedbackStyles, metaAttributes } from './feedback.js';
import { topBar } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { firstShot, floatCard, floatStyles } from './float.js';
import { fullscreenStyles, styles } from './styles.js';
import { cursorToggle, overlayMarkup, stepData } from './overlay.js';

export {
  ACTION_LABEL_MAX,
  actionLabel,
  BOX_AFTER_MS,
  BOX_BEFORE_MS,
  GLIDE_S,
  stepAction,
  stepBox,
} from './overlay.js';
import {
  type CaseView,
  caseViews,
  checksNote,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
  reloads,
  stepParts,
  type StepView,
  statusLabel,
  stopOf,
  previewMs,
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
 * only lays the page out again (`.focus`, see `PLAYER_JS`; on a phone over the whole screen, without the top bar): the top bar, the video as big as fits with its address over it and
 * the step playing now as a caption under it, and the controls; the prompt and the script are left
 * out. A session video that does not load
 * is remembered as broken on its own (see `PLAYER_JS`). Without script, timecodes open the video
 * file at their time, and every step reads in full contrast.
 *
 * Over the video it also draws what the mouse and keyboard did, with its "Cursor" switch (see
 * `OVERLAY_JS`); the box of the step's element gives way to a typing ring or an action's label. A link to a moment (`#t=`, see
 * `PLAYER_JS`) opens the player there, paused, with the step playing then marked.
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
  const say=a=>caption(cap,a&&a.querySelector('.wt-text'));
  const steps=[...d.querySelectorAll('.wt-step[data-t]')];
  const idle=[...d.querySelectorAll('.idle[data-a]')].map(e=>({s:e.closest('.track').dataset.s,a:Number(e.dataset.a),b:Number(e.dataset.b)}));
  const skipB=d.getElementById('wt-skip'),expB=d.getElementById('wt-expand');
  let on=null,skip=!!skipB,P=null;const sk='screw-bugs-skip';try{skip=skip&&localStorage.getItem(sk)!=='off'}catch(e){}if(skipB)skipB.setAttribute('aria-pressed',String(skip));
  w.classList.add('live');
  const hide=()=>{box.hidden=true};
  const O=pointer('wt',{rows:steps,box,P:()=>P}),geo=O.geo,put=O.put,fx=O.fx;
  const draw=(t,g)=>{if(P.down()!==null||!g||!on||!on.dataset.box||t<Number(on.dataset.b0)||t>Number(on.dataset.b1))return hide();const b=on.dataset.box.split(' ').map(Number);put(box,g.x+b[0]*g.w,g.y+b[1]*g.h,b[2]*g.w,b[3]*g.h);box.querySelector('span').textContent=on.dataset.label||'';box.hidden=false};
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
 * As the report's: the video by relative path, one script by hash, from the network only Google
 * Fonts' stylesheet and its fonts, and connections only for the Feedback button's posts; with an
 * asset base URL, images and media from its origin too, and another feedback origin (or none).
 */
export const walkthroughCsp = (
  assetOrigin?: string,
  feedbackOrigin: string | false = DEFAULT_FEEDBACK_ORIGIN,
): string =>
  contentPolicy(
    cspHash(WALKTHROUGH_SCRIPT),
    assetOrigin,
    feedbackOrigin === false ? undefined : feedbackOrigin,
  );

/** The local walkthrough's policy (`renderWalkthrough` without options). */
export const WALKTHROUGH_CSP = walkthroughCsp();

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
.wt-problems .wt-last { white-space: nowrap; }
.wt-problems .wt-last .wt-pill { margin-left: 4px; }

/* The box of the element a step acted on, drawn over the video (the rest: \`overlayStyles\`). */
.wt-box { position: absolute; outline: 3px solid var(--mark-step); outline-offset: 3px; border-radius: 2px; box-shadow: 0 0 0 3px rgba(255, 255, 255, .85); pointer-events: none; }
.wt-box span { position: absolute; left: -2px; top: 100%; margin-top: 9px; font: 500 12px/1.4 var(--sans); color: #fff; background: var(--mark-step); padding: 1px 6px; border-radius: 3px; white-space: nowrap; }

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

/* Fullscreen (see the shared \`.fs\` styles) leaves out the prompt, the script and the notes; the
   caption takes the place of the label by the cursor. */
.wt:is(:fullscreen, .focus) > .prompt, .wt:is(:fullscreen, .focus) :is(.alert, .wt-panel, .wt-problems, .wt-notes) { display: none !important; }
.wt-stage { --fs-top: var(--wt-top); }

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

const stepRow = (
  view: CaseView,
  step: StepView,
  sessions: ReadonlyMap<number, string>,
  meta: boolean,
) => {
  const { entry } = view;
  const session = sessionOf(entry);
  const parts = stepParts(step.step);
  const plain = parts.map((p) => p.text).join('');
  const ms = step.timing?.startMs;
  const decided = step.state === 'decided';
  const fb = metaAttributes(meta, { step: step.index });
  return html`<li
    class="wt-step st-${step.state}${decided ? ` s-${view.checkStatus}` : ''}"
    id="${`wt-${entry.id}-${step.index}`}"
    ${stepData(entry, step, sessions)}${fb}
  >
    ${pill(sessions, session, ms, plain)}
    <span class="wt-text"
      >${captionIcon(step.step)}${textParts(parts)}${
        step.implicit
          ? html` <span class="wt-state">(added: every case starts at the job URL)</span>`
          : ''
      }${notRun[step.state] ? html` <span class="wt-state">(${notRun[step.state]})</span>` : ''}</span
    >
    ${decided && entry.reason ? why(entry, view.checkStatus) : ''}
  </li>`;
};

const caseBlock = (
  view: CaseView,
  position: number,
  sessions: ReadonlyMap<number, string>,
  meta: boolean,
) => {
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
  const fb = metaAttributes(meta, { case: entry.id });
  const attrs = html`class="wt-case s-${entry.status}" id="${`wt-${entry.id}`}"${fb}`;
  return html`<li ${attrs}>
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
            ${steps.map((step) => stepRow(view, step, sessions, meta))}
          </ol>`
        : html`<p class="wt-case-note">No steps recorded for this case.</p>`
    }
  </li>`;
};

/**
 * ` · last step that worked: Step 3 0:12` after a failed or blocked case's reason, its pill playing
 * from that step, so the reader watches the flow go another way; nothing when no step worked.
 */
const lastWorkedNote = (view: CaseView, sessions: ReadonlyMap<number, string>) => {
  const last = stopOf(view)?.lastWorked;
  const ms = last?.timing?.startMs;
  if (last === undefined || ms === undefined || !sessions.has(sessionOf(view.entry))) return '';
  const words = stepParts(last.step)
    .map((p) => p.text)
    .join('');
  return html`<span class="wt-last">
    · last step that worked${last.implicit ? '' : ` (step ${last.index})`}
    ${pill(sessions, sessionOf(view.entry), ms, `the last step that worked: ${words}`)}</span
  >`;
};

/** Cases that did not pass, each with a link to where it was decided and to the last step that worked. */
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
            }${lastWorkedNote(view, sessions)}</span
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
  const feedback = feedbackOf(options);
  const csp = walkthroughCsp(assets.origin, feedback?.origin ?? false);
  const stageAttrs = html`class="wt-stage fs-stage"${metaAttributes(assets.meta, { player: '' })}`;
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
    ${overlayMarkup('wt')}`;
  // The step playing now, under the video in fullscreen; the page's script copies its words in.
  const caption = html`<p class="fs-cap" id="wt-cap" hidden></p>`;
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
          initialUrl: urlAt(urls, first.number, previewMs(urls, first.number, 0)),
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
          toggles: html`${idle.length > 0 ? toggleButton('wt-skip', html`Skip<span class="wide"> inactive</span>`, true) : ''}${cursorToggle('wt')}`,
        })}`;
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${generatorMeta(bundle)}
        <meta http-equiv="Content-Security-Policy" content="${csp}" />
        ${favicon} ${webFonts}
        <title>${`Walkthrough · screw-bugs ${bundle.jobId}`}</title>
        <style>
          ${new Markup(styles + walkthroughStyles + floatStyles + fullscreenStyles + (feedback ? feedbackStyles : ''))}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`wt fs device-${bundle.device.kind}`}" style="${shapeStyle(bundle)}">
          ${topBar(bundle.startedAt, bundle.jobId, { href: report, name: 'Report', icon: 'file-text' }, options?.share !== false, feedback !== undefined)}
          ${promptBlock(askedOf(spec)?.prompt)}
          ${
            ledger.error
              ? html`<div class="alert" role="note">
                  <strong>The run stopped early.</strong> ${ledger.error}
                </div>`
              : ''
          }
          <main class="wt-main fs-main">
            <div ${stageAttrs}>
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
                ${views.map((view, i) => caseBlock(view, i + 1, sessions, assets.meta))}
              </ol>
            </section>
            ${problemsBlock(views, sessions)}
          </main>
          ${floatCard({
            href: report,
            label: 'Check out the report',
            short: 'Report',
            icon: 'file-text',
            image: firstShot(views, assets),
          })}
          ${feedback ? feedbackMarkup(feedback, bundle, 'walkthrough', options?.assetBaseUrl !== undefined) : ''}
        </div>
      </body>
    </html> `;
  return page.value;
};
