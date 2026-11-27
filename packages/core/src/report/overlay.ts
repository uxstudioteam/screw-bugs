import { clampBox } from '../core/index.js';
import type { CaseEntry, Shot, Step, StepAction } from '../schema/index.js';
import { html } from './markup.js';
import { fragmentSeconds, stepParts, stepText, type StepView } from './view.js';

/*
 * What both players draw over the video from each step's recorded action (`StepTiming.action`):
 * a cursor, ripples where the mouse pressed, rings around fields typed into and short labels of
 * the actions, with a "Cursor" switch, remembered like the theme. The walkthrough also draws the
 * box of the element a step acted on (`stepBox`). Nothing is added to the page under test or to
 * the video; all of it is drawn by the page's script (`OVERLAY_JS`) from data on the steps
 * (`stepData`), following the player's time.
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

/**
 * A step's data for the page's script, as attributes, when it has a time on a video here: its
 * session and time (`data-s`, `data-t`), a hover that ran (`data-hv`), the box of its element and
 * when to draw it (`data-box`, `data-b0`, `data-b1`, `data-label`) and its action (`data-act`, when
 * it happened, when its step ended, its label, the point the mouse pressed and the element). A
 * fill or a hover records no element of its own (its input is not watched): its ring (a fill's)
 * and its label are placed by the step's box, when there is one, from the screenshot taken at the
 * step.
 */
export const stepData = (
  entry: CaseEntry,
  step: StepView,
  sessions: ReadonlyMap<number, string>,
) => {
  const session = entry.session ?? 1;
  const ms = step.timing?.startMs;
  if (ms === undefined || step.timing === undefined || !sessions.has(session)) return '';
  const box = stepBox(entry, step);
  const acted = stepAction(step.timing.action);
  const unwatched = step.timing.action?.kind === 'fill' || step.timing.action?.kind === 'hover';
  const action =
    acted !== undefined && acted.tb === undefined && unwatched && box
      ? { ...acted, tb: box.box }
      : acted;
  return html` data-s="${String(session)}"
  data-t="${fragmentSeconds(ms)}"${step.step.action === 'hover' ? html` data-hv` : ''}${
    box
      ? html` data-box="${box.box}" data-b0="${fragmentSeconds(box.from)}"
        data-b1="${fragmentSeconds(box.to)}" data-label="${stepLabel(step)}"`
      : ''
  }${
    action
      ? html` data-act="${step.timing.action?.kind ?? ''}"${action.at ? html` data-at="${action.at}"` : ''}
        data-a1="${fragmentSeconds(step.timing.endMs)}" data-al="${actionLabel(step.step)}"
        ${action.pt ? html` data-pt="${action.pt}"` : ''}${action.tb ? html` data-tb="${action.tb}"` : ''}`
      : ''
  }`;
};

/** The mouse pointer drawn over the video; its tip is at (3, 2) of its 22 × 22 box. */
const cursorSvg = (prefix: string) =>
  html`<div class="ov-cursor" id="${`${prefix}-cursor`}" hidden>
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

/** What is drawn over the video, all hidden until the script shows it. */
export const overlayMarkup = (prefix: string) =>
  html`<div class="ov-ring" id="${`${prefix}-ring`}" hidden></div>
    <div class="ov-ripple" id="${`${prefix}-ripple`}" hidden></div>
    ${cursorSvg(prefix)}
    <span class="ov-act" id="${`${prefix}-act`}" hidden></span>`;

/** The "Cursor" switch, hidden until the script finds an action to draw. */
export const cursorToggle = (prefix: string) =>
  html`<label class="toggle" id="${`${prefix}-cursor-toggle`}" hidden
    ><input type="checkbox" id="${`${prefix}-cursor-on`}" checked /> Cursor</label
  >`;

export const overlayStyles = /* css */ `
/* Over the video: the cursor, ripples, typing rings and action labels (see overlay.ts). */
.ov-cursor, .ov-ripple, .ov-ring, .ov-act { position: absolute; pointer-events: none; }
.ov-cursor { width: 22px; height: 22px; z-index: 4; filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, .5)); }
.ov-cursor svg { display: block; }
.ov-ripple { width: 44px; height: 44px; border-radius: 50%; border: 3px solid var(--mark-step); background: rgba(47, 111, 214, .22); z-index: 3; }
.ov-ring { border-radius: 4px; box-shadow: 0 0 0 3px var(--mark-step), 0 0 0 7px rgba(47, 111, 214, .28); z-index: 2; }
.ov-act { z-index: 5; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 12px/1.45 var(--sans); color: #fff; background: rgba(17, 17, 17, .88); padding: 3px 8px; border-radius: 4px; box-shadow: 0 1px 3px rgba(0, 0, 0, .3); }
`;

/**
 * The script's part, in `PLAYER_JS`: `pointer(prefix, o)` reads the steps' data (`o.rows`, see
 * `stepData`) and returns `fx(t, g)`, which draws, for the session playing (`o.P()`) at time `t`
 * on the video's frame `g` (from `geo()`): a cursor that shows from the first point the mouse
 * pressed, glides to each next one (eased, over at most `GLIDE_S` before it) and rests there, a
 * ripple where and when it pressed, a ring in place of the step's box (`o.box`, the walkthrough's)
 * around a field typed into (when that box shows: a fill records no time or element of its own),
 * and a short label of the action (the latest one that happened, else the one the cursor is
 * gliding to; the box's own label gives way to it; one whose time was not recorded is labelled
 * while its step plays, and has no cursor or ripple). A hover moves the mouse but records no
 * point (see `StepAction.atMs`), so from when its step starts (any hover step that ran, also one
 * that failed or was blocked, which may have moved the mouse all the same; its `data-hv`) the
 * cursor is hidden until the next point the mouse pressed, rather than shown where the mouse no
 * longer is. All of it follows the player's time, so seeking or pausing shows the state at that
 * moment. With less motion preferred, the cursor jumps instead of gliding and there is no
 * ripple. The "Cursor" switch (shown only when there is an action) turns it off, remembered like
 * the theme. Plain ES2020; no backslashes.
 */
export const OVERLAY_JS = `const pointer=(p,o)=>{
  const v=d.getElementById(p+'-video'),box=o.box||null,lab=box&&box.querySelector('span');
  const C=d.getElementById(p+'-cursor'),R=d.getElementById(p+'-ripple'),G=d.getElementById(p+'-ring'),L=d.getElementById(p+'-act'),T=d.getElementById(p+'-cursor-on'),ck='screw-bugs-cursor';
  const geo=()=>{const vw=v.videoWidth,vh=v.videoHeight,cw=v.clientWidth,ch=v.clientHeight;if(!vw||!vh||!cw||!ch)return null;const s=Math.min(cw/vw,ch/vh);return{x:v.offsetLeft+(cw-vw*s)/2,y:v.offsetTop+(ch-vh*s)/2,w:vw*s,h:vh*s}};
  const put=(e,x,y,bw,bh)=>{e.style.left=x+'px';e.style.top=y+'px';if(bw!==undefined){e.style.width=bw+'px';e.style.height=bh+'px'}};
  const nums=x=>x?x.split(' ').map(Number):null;
  const acts=o.rows.filter(e=>e.dataset.act&&e.dataset.s).map(e=>({s:e.dataset.s,at:e.dataset.at?Number(e.dataset.at):NaN,t0:Number(e.dataset.t),t1:Number(e.dataset.a1),b0:Number(e.dataset.b0),b1:Number(e.dataset.b1),k:e.dataset.act,p:nums(e.dataset.pt),b:nums(e.dataset.tb),l:e.dataset.al||''})).sort((a,b)=>(a.at>=0?a.at:a.t0)-(b.at>=0?b.at:b.t0));
  const hv=o.rows.filter(e=>e.hasAttribute('data-hv')&&e.dataset.s).map(e=>({s:e.dataset.s,t0:Number(e.dataset.t)}));
  let fon=true;try{fon=localStorage.getItem(ck)!=='off'}catch(e){}
  const fx=(t,g)=>{
    C.hidden=R.hidden=G.hidden=L.hidden=true;if(lab)lab.hidden=false;
    const P=o.P();if(!fon||!P||P.down()!==null||!g)return;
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
    if(f){const xy2=xy(f.b);put(G,xy2[0],xy2[1],f.b[2]*g.w,f.b[3]*g.h);G.hidden=false;if(box)box.hidden=true}
    if(l&&l.l){L.textContent=l.l;L.hidden=false;let x=g.x+10,y=g.y+10;if(l.p){const q=xy(l.p);x=q[0]+14;y=q[1]+20}else if(l.b){const q=xy(l.b);x=q[0];y=q[1]+l.b[3]*g.h+10}if(y+L.offsetHeight>g.y+g.h-4)y=l.b?g.y+l.b[1]*g.h-L.offsetHeight-10:g.y+g.h-L.offsetHeight-4;put(L,Math.max(g.x+4,Math.min(x,g.x+g.w-L.offsetWidth-4)),Math.max(g.y+4,y))}
    if(lab)lab.hidden=!L.hidden;
  };
  if(T&&acts.length){T.checked=fon;T.closest('label').hidden=false;T.addEventListener('change',()=>{fon=T.checked;try{localStorage.setItem(ck,fon?'on':'off')}catch(e){}const P=o.P();if(P)P.update()})}
  return {fx,geo,put};
};`;
