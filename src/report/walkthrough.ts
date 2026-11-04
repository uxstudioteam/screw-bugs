import { clampBox } from '../core/index.js';
import {
  type CaseEntry,
  type ReportBundle,
  runFiles,
  type Shot,
  type Step,
  type StepAction,
} from '../schema/index.js';
import { badge, html, icon, Markup, safeRelative, textParts, themeSwitch } from './markup.js';
import { cspHash } from './sha256.js';
import { styles } from './styles.js';
import {
  type CaseView,
  caseViews,
  stepText,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  stepParts,
  type StepView,
} from './view.js';

/*
 * The walkthrough: one player for the run's video, and below it the script, every step of every
 * case in run order with its timecode. The step playing now is shown in full contrast and the
 * script keeps it in view; any timecode seeks the player there (switching to its session's video)
 * and plays. Cases that did not pass say why at the step that decided them, in the report's words.
 * Like the report it loads nothing from the network and links the video by relative path.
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
 * The page's one script, allowed by its hash in the Content Security Policy. It sets the theme as
 * the report does. With a player, it marks the step playing now (the last step of the video's
 * session whose time is at or before the player's), keeps it in view in the script (without
 * motion when the reader prefers less), draws the box of the element it acted on over the video
 * while that was measured, makes timecodes seek (and switch session videos) instead of opening
 * the file, and goes on to the next session's video when one ends. A session video that does not
 * load is remembered as broken on its own: the note takes the player's place, naming that file,
 * while timecodes of the other sessions still load and play theirs (and bring the player back);
 * moving on skips broken ones. Without script, timecodes open the video file at their time, and
 * every step reads in full contrast.
 *
 * Over the video it also draws, from each step's recorded action (`stepAction`) and only for the
 * session playing, what the mouse and keyboard did: a cursor that shows from the first point the
 * mouse pressed, glides to each next one (eased, over at most `GLIDE_S` before it) and rests there, a ripple where and when it
 * pressed, a ring in place of the step's box around a field typed into (when that box shows: a
 * fill records no time or element of its own), and a short
 * label of the action (the latest one that happened, else the one the cursor is gliding to; the
 * box's own label gives way to it; one whose time was not recorded is labelled while its step
 * plays, and has no cursor or ripple). All of
 * it follows the player's time, so seeking or pausing shows the state at that moment. With less
 * motion preferred, the cursor jumps instead of gliding and there is no ripple. A "Show cursor"
 * switch turns it off, remembered like the theme. Nothing is added to the page under test or to
 * the video.
 */
export const WALKTHROUGH_SCRIPT = `(()=>{const d=document,r=d.documentElement,k='screw-bugs-theme';const set=m=>{r.dataset.theme=m;d.querySelectorAll('[data-theme-set]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeSet===m)))};let m='system';try{m=localStorage.getItem(k)||m}catch(e){}r.dataset.theme=m;const still=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;d.addEventListener('DOMContentLoaded',()=>{set(r.dataset.theme);const th=d.getElementById('theme');if(th)th.hidden=false;d.addEventListener('click',e=>{const b=e.target.closest('[data-theme-set]');if(!b)return;set(b.dataset.themeSet);try{localStorage.setItem(k,b.dataset.themeSet)}catch(e){}});const v=d.getElementById('wt-video');if(!v)return;const w=d.querySelector('.wt'),fig=v.closest('.wt-player'),panel=d.getElementById('wt-script'),box=d.getElementById('wt-box'),note=d.getElementById('wt-unloaded');const srcs=new Map([...d.querySelectorAll('[data-session-src]')].map(e=>[e.dataset.session,e.dataset.sessionSrc]));const order=[...srcs.keys()];const steps=[...d.querySelectorAll('.wt-step[data-t]')];const dead=new Set();let cur=v.dataset.session,on=null,down=null,ask=0,auto=false;w.classList.add('live');const hide=()=>{box.hidden=true};const show=s=>{down=s;v.pause();hide();update();w.classList.remove('live');fig.classList.add('broken');if(note){note.hidden=false;const a=note.querySelector('a');if(a){a.href=srcs.get(s);a.textContent=srcs.get(s)}}};const fine=()=>{if(down===null)return;down=null;fig.classList.remove('broken');w.classList.add('live');if(note)note.hidden=true};const next=s=>order.slice(order.indexOf(s)+1).find(n=>!dead.has(n));const geo=()=>{const vw=v.videoWidth,vh=v.videoHeight,cw=v.clientWidth,ch=v.clientHeight;if(!vw||!vh||!cw||!ch)return null;const s=Math.min(cw/vw,ch/vh);return{x:v.offsetLeft+(cw-vw*s)/2,y:v.offsetTop+(ch-vh*s)/2,w:vw*s,h:vh*s}};const put=(e,x,y,w,h)=>{e.style.left=x+'px';e.style.top=y+'px';if(w!==undefined){e.style.width=w+'px';e.style.height=h+'px'}};const draw=(t,g)=>{if(down!==null||!g||!on||!on.dataset.box||t<Number(on.dataset.b0)||t>Number(on.dataset.b1))return hide();const [x,y,bw,bh]=on.dataset.box.split(' ').map(Number);put(box,g.x+x*g.w,g.y+y*g.h,bw*g.w,bh*g.h);box.querySelector('span').textContent=on.dataset.label||'';box.hidden=false};const C=d.getElementById('wt-cursor'),R=d.getElementById('wt-ripple'),G=d.getElementById('wt-ring'),L=d.getElementById('wt-act'),T=d.getElementById('wt-cursor-on'),ck='screw-bugs-cursor';const nums=x=>x?x.split(' ').map(Number):null;const acts=[...d.querySelectorAll('.wt-step[data-act][data-s]')].map(e=>({s:e.dataset.s,at:e.dataset.at?Number(e.dataset.at):NaN,t0:Number(e.dataset.t),t1:Number(e.dataset.a1),b0:Number(e.dataset.b0),b1:Number(e.dataset.b1),k:e.dataset.act,p:nums(e.dataset.pt),b:nums(e.dataset.tb),l:e.dataset.al||''})).sort((a,b)=>(a.at>=0?a.at:a.t0)-(b.at>=0?b.at:b.t0));let fon=true;try{fon=localStorage.getItem(ck)!=='off'}catch(e){}const fx=(t,g)=>{C.hidden=R.hidden=G.hidden=L.hidden=true;box.querySelector('span').hidden=false;if(!fon||down!==null||!g)return;const m=still(),mine=acts.filter(a=>a.s===cur),ptr=mine.filter(a=>a.p),xy=p=>[g.x+p[0]*g.w,g.y+p[1]*g.h];let i=-1;ptr.forEach((a,j)=>{if(a.at<=t)i=j});const a=ptr[i],n=ptr[i+1];let c=a?a.p:null;if(n&&a){const w=Math.min(${GLIDE_S},a?n.at-a.at:${GLIDE_S}),q=w>0?(t-n.at+w)/w:1;if(q>=0){const e=q<.5?4*q*q*q:1-Math.pow(2-2*q,3)/2;c=!m&&q<1?[a.p[0]+(n.p[0]-a.p[0])*e,a.p[1]+(n.p[1]-a.p[1])*e]:n.p}}if(c){const [x,y]=xy(c);put(C,x-3,y-2);C.hidden=false}if(a&&!m&&t-a.at<.6){const q=(t-a.at)/.6,[x,y]=xy(a.p);put(R,x,y);R.style.transform='translate(-50%,-50%) scale('+(.35+q*1.3)+')';R.style.opacity=String(1-q);R.hidden=false}let f=null,l=null,u=null;for(const a of mine){if(a.k==='fill'&&a.b&&t>=a.b0&&t<=a.b1)f=a;if(a.k==='fill'||!(a.at>=0)?t>=a.t0&&t<=a.t1:t>=a.at&&t<=a.at+1.5)l=a;else if(!u&&a.p&&a.at>t&&a.at-t<=${GLIDE_S})u=a}l=l||u;if(f){const [x,y]=xy(f.b);put(G,x,y,f.b[2]*g.w,f.b[3]*g.h);G.hidden=false;box.hidden=true}if(l&&l.l){L.textContent=l.l;L.hidden=false;let x=g.x+10,y=g.y+10;if(l.p){[x,y]=xy(l.p);x+=14;y+=20}else if(l.b){[x,y]=xy(l.b);y+=l.b[3]*g.h+10}if(y+L.offsetHeight>g.y+g.h-4)y=l.b?g.y+l.b[1]*g.h-L.offsetHeight-10:g.y+g.h-L.offsetHeight-4;put(L,Math.max(g.x+4,Math.min(x,g.x+g.w-L.offsetWidth-4)),Math.max(g.y+4,y))}box.querySelector('span').hidden=!L.hidden};if(T&&acts.length){T.checked=fon;T.closest('label').hidden=false;T.addEventListener('change',()=>{fon=T.checked;try{localStorage.setItem(ck,fon?'on':'off')}catch(e){}update()})}const update=()=>{const t=v.currentTime;let a=null;for(const s of steps){if(s.dataset.s===cur&&Number(s.dataset.t)<=t+0.02)a=s}if(a!==on){if(on){on.classList.remove('on');on.removeAttribute('aria-current');on.closest('.wt-case').classList.remove('on')}on=a;if(a){a.classList.add('on');a.setAttribute('aria-current','step');a.closest('.wt-case').classList.add('on');const p=panel.getBoundingClientRect(),q=a.getBoundingClientRect();if(q.top<p.top||q.bottom>p.bottom)panel.scrollBy({top:q.top-p.top-p.height/3,behavior:still()?'auto':'smooth'})}}const g=geo();draw(t,g);fx(t,g)};let raf=0;const tick=()=>{update();raf=v.paused?0:requestAnimationFrame(tick)};['timeupdate','seeked','loadedmetadata','pause'].forEach(n=>v.addEventListener(n,update));v.addEventListener('play',()=>{if(!raf)raf=requestAnimationFrame(tick)});addEventListener('resize',update);const load=(s,t,play,a=false)=>{const my=++ask;auto=a;if(dead.has(s))return show(s);if(s!==cur||!v.currentSrc||v.error){cur=s;v.dataset.session=s;v.src=srcs.get(s);v.load()}const go=()=>{if(my!==ask)return;auto=false;fine();v.currentTime=t;update();if(play)v.play().catch(()=>{})};if(v.readyState>0)go();else v.addEventListener('loadedmetadata',go,{once:true})};const bad=()=>{if(!v.error)return;dead.add(cur);const n=auto?next(cur):undefined;if(n!==undefined)return load(n,0,true,true);auto=false;show(cur)};v.addEventListener('error',bad);if(v.error)bad();v.addEventListener('ended',()=>{const n=next(cur);if(n!==undefined)load(n,0,true,true)});d.addEventListener('click',e=>{const a=e.target.closest('a[data-t]');if(!a||!srcs.has(a.dataset.s))return;e.preventDefault();if(fig.getBoundingClientRect().bottom<0)fig.scrollIntoView({block:'start',behavior:still()?'auto':'smooth'});load(a.dataset.s,Number(a.dataset.t),true)})})})();`;

const scriptTag = new Markup(`<script>${WALKTHROUGH_SCRIPT}</script>`);

/** As the report's: nothing from the network, the video by relative path, one script by hash. */
export const WALKTHROUGH_CSP =
  "default-src 'none'; img-src 'self' file: data:; media-src 'self' file:; " +
  `style-src 'unsafe-inline'; script-src ${cspHash(WALKTHROUGH_SCRIPT)}; base-uri 'none'; form-action 'none'`;

const walkthroughStyles = `
.wt-top { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; margin: 18px 0 0; }
.wt-top h1 { margin: 0; font-size: 24px; letter-spacing: -0.01em; }
.wt-report { font-weight: 600; }
.wt-problems { margin: 18px 0 0; padding: 12px 16px; border: 1px solid var(--rule-2); border-radius: 4px; background: var(--paper); }
.wt-problems h2 { margin: 0 0 8px; }
.wt-problems ul { list-style: none; margin: 0; padding: 0; }
.wt-problems li { display: grid; grid-template-columns: auto auto minmax(0, 1fr); gap: 10px; align-items: baseline; padding: 6px 0; border-top: 1px solid var(--rule); }
.wt-problems li:first-child { border-top: 0; }
.wt-problems .why { overflow-wrap: anywhere; }
.wt-player { margin: 20px 0 0; }
.wt-screen { position: relative; }
.wt-screen video { display: block; width: 100%; max-height: 48vh; aspect-ratio: auto 16 / 10; background: var(--player); border-radius: 6px; }
.wt-box { position: absolute; outline: 3px solid var(--mark-step); outline-offset: 3px; border-radius: 2px; box-shadow: 0 0 0 3px rgba(255, 255, 255, .85); pointer-events: none; }
.wt-box[hidden] { display: none; }
.wt-box span { position: absolute; left: -2px; top: 100%; margin-top: 9px; font: 600 11px/1.4 var(--sans); color: #fff; background: var(--mark-step); padding: 1px 6px; border-radius: 3px; white-space: nowrap; }
.wt-cursor, .wt-ripple, .wt-ring, .wt-act { position: absolute; pointer-events: none; }
.wt-cursor { width: 22px; height: 22px; z-index: 4; filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, .5)); }
.wt-cursor svg { display: block; }
.wt-ripple { width: 44px; height: 44px; border-radius: 50%; border: 3px solid var(--mark-step); background: rgba(47, 111, 214, .22); z-index: 3; }
.wt-ring { border-radius: 4px; box-shadow: 0 0 0 3px var(--mark-step), 0 0 0 7px rgba(47, 111, 214, .28); z-index: 2; }
.wt-act { z-index: 5; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 12px/1.45 var(--sans); color: #fff; background: rgba(17, 17, 17, .88); padding: 3px 8px; border-radius: 4px; box-shadow: 0 1px 3px rgba(0, 0, 0, .3); }
.wt-cursor[hidden], .wt-ripple[hidden], .wt-ring[hidden], .wt-act[hidden] { display: none; }
.wt-controls { display: flex; justify-content: flex-end; margin: 6px 0 0; font-size: 13px; color: var(--ink-2); }
.wt-controls label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.wt-controls label[hidden] { display: none; }
.wt-player.broken .wt-controls { display: none; }
.wt-player .unloaded { margin: 0; padding: 28px 20px; border: 1px dashed var(--rule-2); border-radius: 6px; background: var(--paper); text-align: center; overflow-wrap: anywhere; }
.wt-player.broken .wt-screen { display: none; }
.wt-novideo { margin: 20px 0 0; padding: 12px 16px; border: 1px dashed var(--rule-2); border-radius: 4px; background: var(--paper); }
.wt-script { list-style: none; margin: 14px 0 0; padding: 0 4px 0 0; max-height: 48vh; overflow-y: auto; border-top: 1px solid var(--ink); }
.wt-case { padding: 14px 0 10px; border-bottom: 1px solid var(--rule); }
.wt-case-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 0 0 8px; font-size: 15px; }
.wt-case-head h2 { margin: 0; font-size: 15.5px; }
.wt-case-head .case-n { font: 500 12px var(--mono); color: var(--ink-3); }
.wt-case-note { margin: 0 0 8px; font-size: 13px; color: var(--ink-3); }
.wt-steps { list-style: none; margin: 0; padding: 0; }
.wt-step { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 12px; align-items: baseline; padding: 5px 0; color: var(--ink); }
.wt-pill { justify-self: start; display: inline-block; min-width: 58px; text-align: center; font: 600 12.5px/1.5 var(--mono); padding: 1px 8px; border-radius: 999px; background: var(--ink); color: var(--bg); text-decoration: none; }
a.wt-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.wt-pill.off { background: transparent; color: var(--ink-3); border: 1px dashed var(--rule-2); }
.wt-text { overflow-wrap: anywhere; }
.wt-text code { padding: 1px 5px; border-radius: 3px; background: var(--paper); }
.wt-state { font-size: 12px; color: var(--ink-3); margin-left: 6px; }
.wt-why { grid-column: 2; margin: 4px 0 2px; padding: 8px 12px; border-radius: 4px; background: var(--c-bg); color: var(--ink); box-shadow: inset 3px 0 0 var(--c); overflow-wrap: anywhere; white-space: pre-wrap; }
.wt-why .badge { margin-right: 6px; }
.wt.live .wt-step { color: var(--ink-3); }
.wt.live .wt-step .wt-pill:not(.off) { background: var(--rule); color: var(--ink-3); }
.wt.live .wt-step.on { color: var(--ink); }
.wt.live .wt-step.on .wt-pill:not(.off) { background: var(--ink); color: var(--bg); }
.wt.live .wt-step .wt-why { color: var(--ink); }
.wt.live .wt-case-head .case-n { color: var(--ink-3); }
.wt.live .wt-case.on .wt-case-head .case-n { color: var(--ink); font-weight: 700; }
@media (max-width: 680px) { .wt-step { grid-template-columns: 64px minmax(0, 1fr); gap: 8px; } }
`;

/** A session whose video can be played here: its number and relative path. */
interface Playable {
  readonly number: number;
  readonly src: string;
}

const playableSessions = (bundle: ReportBundle): ReadonlyArray<Playable> =>
  (bundle.ledger.sessions ?? []).flatMap((session) => {
    const src = safeRelative(session.video);
    return src === undefined ? [] : [{ number: session.number, src }];
  });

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

const stepRow = (view: CaseView, step: StepView, sessions: ReadonlyMap<number, string>) => {
  const { entry } = view;
  const session = sessionOf(entry);
  const parts = stepParts(step.step);
  const plain = parts.map((p) => p.text).join('');
  const ms = step.timing?.startMs;
  const timed = ms !== undefined && sessions.has(session);
  const box = timed ? stepBox(entry, step) : undefined;
  const acted = timed ? stepAction(step.timing?.action) : undefined;
  // A fill records no element of its own (its input is not watched): its ring is the step's box,
  // drawn when that is, from the screenshot taken at the step.
  const action =
    acted !== undefined && acted.tb === undefined && step.timing?.action?.kind === 'fill' && box
      ? { ...acted, tb: box.box }
      : acted;
  const decided = step.state === 'decided';
  return html`<li
    class="wt-step st-${step.state}${decided ? ` s-${entry.status}` : ''}"
    id="${`wt-${entry.id}-${step.index}`}"
    ${timed ? html` data-s="${String(session)}" data-t="${fragmentSeconds(ms)}"` : ''}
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
      >${textParts(parts)}${
        step.implicit
          ? html` <span class="wt-state">(added: every case starts at the job URL)</span>`
          : ''
      }${notRun[step.state] ? html` <span class="wt-state">(${notRun[step.state]})</span>` : ''}</span
    >
    ${decided && entry.reason ? html`<p class="wt-why">${badge(entry.status)}${entry.reason}</p>` : ''}
  </li>`;
};

const caseBlock = (view: CaseView, position: number, sessions: ReadonlyMap<number, string>) => {
  const { entry } = view;
  const session = sessionOf(entry);
  const decidedShown = view.steps.some((s) => s.state === 'decided');
  const why =
    entry.reason && !decidedShown
      ? html`<p class="wt-why wt-case-why s-${entry.status}">
          ${badge(entry.status)}${entry.reason}
        </p>`
      : '';
  const timedButNoVideo =
    view.steps.some((s) => s.timing !== undefined) && !sessions.has(session)
      ? html`<p class="wt-case-note">
          Session ${session} has no video, so these times cannot be played.
        </p>`
      : '';
  return html`<li class="wt-case s-${entry.status}" id="${`wt-${entry.id}`}">
    <div class="wt-case-head">
      <span class="case-n">${String(position).padStart(2, '0')}</span>
      <h2>${entry.title}</h2>
      ${badge(entry.status)} ${pill(sessions, session, entry.startMs, `case ${entry.title}`)}
    </div>
    ${timedButNoVideo}${why}
    ${
      view.steps.length > 0
        ? html`<ol class="wt-steps">
            ${view.steps.map((step) => stepRow(view, step, sessions))}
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
    <h2 id="wt-problems-title" class="label">Did not pass</h2>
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
          ${at}${badge(entry.status)}<span class="why"
            ><a href="${`#wt-${entry.id}`}">${entry.title}</a>${
              entry.reason ? html`: ${entry.reason}` : ''
            }</span
          >
        </li>`;
      })}
    </ul>
  </section>`;
};

/**
 * The run's walkthrough as a self-contained page, written next to its `report.html`: inline CSS,
 * one inline script, no fonts or network. Code decides everything on it; nothing from the agent's
 * write-up is shown. Every piece of text from the job or the page is escaped.
 */
export const renderWalkthrough = (bundle: ReportBundle): string => {
  const { spec, ledger } = bundle;
  const views = caseViews(bundle);
  const playable = playableSessions(bundle);
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const first =
    playable.find((p) =>
      ledger.cases.some((c) => sessionOf(c) === p.number && c.startMs !== undefined),
    ) ?? playable[0];
  const timed = ledger.cases.some((c) => (c.steps ?? []).length > 0);
  const host = URL.canParse(spec.url) ? new URL(spec.url).host : spec.url;
  const report = safeRelative(bundle.files.html) ?? runFiles.html;
  const passed = ledger.cases.filter((c) => c.status === 'passed').length;
  const missingVideo = (ledger.sessions ?? []).filter((s) => s.videoProblem || !s.video);
  const player =
    first === undefined
      ? html`<p class="wt-novideo" role="note">
          <strong>This run has no video</strong>, so the times below cannot be played. The steps and
          results are still listed.
        </p>`
      : html`<figure class="wt-player">
          <div class="wt-screen">
            <video
              id="wt-video"
              controls
              preload="metadata"
              playsinline
              data-session="${String(first.number)}"
              src="${first.src}"
            ></video>
            <div class="wt-box" id="wt-box" hidden><span></span></div>
            <div class="wt-ring" id="wt-ring" hidden></div>
            <div class="wt-ripple" id="wt-ripple" hidden></div>
            ${cursorSvg}
            <span class="wt-act" id="wt-act" hidden></span>
          </div>
          <div class="wt-controls">
            <label id="wt-cursor-toggle" hidden
              ><input type="checkbox" id="wt-cursor-on" checked /> Show cursor</label
            >
          </div>
          <p class="unloaded" id="wt-unloaded" hidden>
            <strong>Video didn't load:</strong> <a href="${first.src}">${first.src}</a>. Open this
            page from its run folder in a browser, or open the file directly.
          </p>
          <ul hidden>
            ${playable.map(
              (p) =>
                html`<li data-session="${String(p.number)}" data-session-src="${p.src}">
                  ${p.src}
                </li>`,
            )}
          </ul>
          ${
            playable.length > 1
              ? html`<figcaption class="note">
                  ${playable.length} session videos; the player moves on to the next when one ends.
                </figcaption>`
              : ''
          }
        </figure>`;
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta http-equiv="Content-Security-Policy" content="${WALKTHROUGH_CSP}" />
        <title>${`Walkthrough · screw-bugs ${bundle.jobId}`}</title>
        <style>
          ${new Markup(styles + walkthroughStyles)}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`page wt device-${bundle.device.kind}`}">
          <header class="masthead">
            <span class="brand">screw-bugs <span class="brand-sub">walkthrough</span></span>
            <span class="job"><code>${bundle.jobId}</code></span>
            <a class="wt-report" href="${report}">Full report</a>
            ${themeSwitch}
          </header>
          <div class="wt-top">
            <h1>
              ${`${passed} of ${ledger.cases.length} ${ledger.cases.length === 1 ? 'case' : 'cases'} passed`}
            </h1>
            <p class="kicker">${host} · ${bundle.device.label} · ${formatTime(bundle.startedAt)}</p>
          </div>
          ${
            ledger.error
              ? html`<div class="alert" role="note">
                  <strong>The run stopped early.</strong> ${ledger.error}
                </div>`
              : ''
          }
          ${problemsBlock(views, sessions)} ${player}
          ${
            first !== undefined && !timed
              ? html`<p class="wt-novideo" role="note">
                  This run recorded no step times, so the steps below cannot be played from here.
                </p>`
              : ''
          }
          ${
            first !== undefined && missingVideo.length > 0
              ? html`<p class="wt-case-note">
                  ${missingVideo.map(
                    (s) =>
                      html`Session ${s.number}: video missing or
                      incomplete${s.videoProblem ? `: ${s.videoProblem}` : '.'} `,
                  )}
                </p>`
              : ''
          }
          <h2 class="label" id="wt-script-title">Script ${icon('chip')} decided by code</h2>
          <ol class="wt-script" id="wt-script" aria-labelledby="wt-script-title">
            ${views.map((view, i) => caseBlock(view, i + 1, sessions))}
          </ol>
          <p class="foot">
            Statuses decided by code in a real browser. Boxes over the video mark the element a step
            acted on, measured as it ran; none is drawn where it was not measured. The cursor,
            clicks and labels over it are drawn here from where each action was recorded; they are
            not in the video itself.
          </p>
        </div>
      </body>
    </html> `;
  return page.value;
};
