import type { ReportBundle, Step } from '../schema/index.js';
import type { Assets } from './assets.js';
import type { IconName } from './icons.js';
import { html, icon, safeRelative, textParts, type Value } from './markup.js';
import { FEEDBACK_JS } from './feedback.js';
import { THEME_BUTTON_JS } from './menu-bar.js';
import { OVERLAY_JS, stepData } from './overlay.js';
import {
  type CaseView,
  displayUrl,
  formatClock,
  fragmentSeconds,
  previewMs,
  sessionLength,
  stepParts,
  type StepView,
  type Reload,
  type UrlPoint,
} from './view.js';

/*
 * The one player both pages have: the run's video in a browser window (or a phone, for a run on
 * a phone), the address the page was at, and two lines of controls under it, never over the
 * video. Without script the video has the browser's own controls and the custom ones stay hidden;
 * the page's script swaps them. A run can have several sessions, each its own video: the player
 * switches its source to the session of what is played.
 */

/** A session whose video can be played here: its number and its URL (its relative path locally). */
export interface Playable {
  readonly number: number;
  readonly src: string;
}

export const playableSessions = (bundle: ReportBundle, assets: Assets): ReadonlyArray<Playable> =>
  (bundle.ledger.sessions ?? []).flatMap((session) => {
    const path = safeRelative(session.video);
    return path === undefined ? [] : [{ number: session.number, src: assets.url(path) }];
  });

/**
 * The shape of the recording, width / height, as the run measured its viewport: from a viewport
 * screenshot, else from an action's viewport. Undefined when the run recorded neither; the player
 * then uses the device's usual shape and letterboxes what differs.
 */
export const recordingShape = (bundle: ReportBundle): number | undefined => {
  for (const entry of bundle.ledger.cases) {
    const shot = (entry.shots ?? []).find((s) => !s.fullPage && s.width > 0 && s.height > 0);
    if (shot !== undefined) return shot.width / shot.height;
    const view = (entry.steps ?? []).find(
      (s) => (s.action?.viewport?.width ?? 0) > 0 && (s.action?.viewport?.height ?? 0) > 0,
    )?.action?.viewport;
    if (view !== undefined) return view.width / view.height;
  }
  return undefined;
};

/** The recording's shape, width / height, or the device's usual one when the run has none. */
export const shapeOf = (bundle: ReportBundle): number =>
  Math.round(
    (recordingShape(bundle) ?? (bundle.device.kind === 'mobile' ? 9 / 19.5 : 16 / 10)) * 10_000,
  ) / 10_000;

/** The recording's shape as CSS custom properties: `--ar` for `aspect-ratio`, `--arw` a number. */
export const shapeStyle = (bundle: ReportBundle) =>
  `--ar:${shapeOf(bundle)} / 1;--arw:${shapeOf(bundle)}`;

/**
 * The prompt the "Copy a prompt for your coding agent" button under a video that does not load
 * copies, for the person to paste into their own coding agent. The page's script fills in what
 * only the browser knows: `{video}` (the file that failed, relative to the run folder), `{page}`
 * (the page's address), `{browser}` (its user agent) and `{error}` (what the video element said).
 */
export const videoFixPrompt = (jobId: string) =>
  [
    `The screw-bugs video of run ${jobId} does not play in my browser. Please find out why and help me watch it.`,
    '',
    `- Video: .screw-bugs/runs/${jobId}/{video}`,
    '- Page I opened: {page}',
    '- Browser: {browser}',
    '- What the browser said: {error}',
    '',
    'Check, in this order:',
    "1. Does the video file exist, and is it more than a few KB? If it is missing or empty, run `npx screw-bugs doctor`, fix what it reports (Playwright's ffmpeg records the video), then run the job again.",
    '2. Can this browser play WebM (VP8)? Safari on iPhone and iPad often cannot. If so, tell me which browser to open it in.',
    `3. Was the page opened as a file, or from a server that does not serve the video? Run \`npx screw-bugs report ${jobId}\` and give me the report URL it prints; that server serves the video. It listens on 127.0.0.1, or on this machine's tailnet name when Tailscale runs, so if I am on another device and the URL does not open there, tell me how to reach it.`,
    '',
    'Do not change or delete anything in the run folder.',
  ].join('\n');

/** What the URL field says at `ms`: the address without its scheme. */
const urlText = (url: string | undefined) => (url === undefined ? '' : displayUrl(url, 120));

/**
 * The player: the window with its URL field and the video (with a big play button over it, which
 * the script shows until the video first plays, by any control, and never again), the note for a video that does not
 * load, the session videos for the script to switch between, every recorded address for the
 * URL field to follow, and the reloads (`reloads`) while which it says "Reloading page" instead.
 * `prefix` names its parts (`<prefix>-video`, `<prefix>-unloaded`, …).
 */
export const playerWindow = (options: {
  readonly prefix: string;
  readonly sessions: ReadonlyArray<Playable>;
  readonly first: Playable;
  /** Seconds into the first video to show at first. */
  readonly startMs: number;
  readonly urls: ReadonlyArray<UrlPoint>;
  readonly initialUrl: string | undefined;
  readonly reloads: ReadonlyArray<Reload>;
  /** Drawn over the video (the walkthrough's boxes and cursor). */
  readonly overlay?: Value;
  /** In the window, after the screen (the walkthrough's caption). */
  readonly below?: Value;
  /** What the player says in the video's place while what is chosen has no video (`none`). */
  readonly none?: Value;
  /**
   * The prompt (`videoFixPrompt`) the note for a video that does not load offers to copy; none on a
   * page hosted elsewhere, whose reader has no run folder to fix.
   */
  readonly fixPrompt?: string;
  readonly extraClass?: string;
}) => {
  const { prefix, sessions, first, startMs, urls, initialUrl, reloads, overlay } = options;
  const shownMs = previewMs(urls, first.number, startMs);
  return html`<figure class="${`player ${options.extraClass ?? ''}`.trim()}">
    <div class="window">
      <div class="toolbar">
        <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="url" title="${initialUrl ?? ''}"
          ><span class="sr">Address: </span
          ><span class="addr" id="${`${prefix}-url`}">${urlText(initialUrl)}</span>${
            reloads.length === 0
              ? ''
              : html`<span class="reload" aria-hidden="true"
                  >${icon('loader-circle', { size: 14, strokeWidth: 2.25 })}Reloading page</span
                >`
          }</span
        >
      </div>
      <div class="screen">
        <video
          id="${`${prefix}-video`}"
          controls
          muted
          preload="metadata"
          playsinline
          data-session="${String(first.number)}"
          ${shownMs === startMs ? '' : html`data-start="${fragmentSeconds(startMs)}"`}
          src="${`${first.src}#t=${fragmentSeconds(shownMs)}`}"
        ></video>
        ${overlay}
        <button
          type="button"
          class="big-play"
          id="${`${prefix}-start`}"
          aria-label="Play video"
          hidden
        >
          <span>${icon('play', { size: 34, filled: true })}</span>
        </button>
      </div>
      <p class="unloaded-video" id="${`${prefix}-unloaded`}" hidden>
        <strong>Video didn't load:</strong> <a href="${first.src}">${first.src}</a>. Open this page
        from its run folder in a browser, or open the file
        directly.${
          options.fixPrompt === undefined
            ? ''
            : html`<span class="fix-video"
                ><button type="button" class="fix-copy" id="${`${prefix}-fix`}">
                  Copy a prompt for your coding agent</button
                ><span class="fix-done" role="status"></span
                ><textarea
                  class="fix-text"
                  readonly
                  rows="8"
                  aria-label="Prompt for your coding agent"
                  data-template="${options.fixPrompt}"
                  hidden
                ></textarea>
              </span>`
        }
      </p>
      ${
        options.none === undefined
          ? ''
          : html`<p class="unloaded-video" id="${`${prefix}-none`}" hidden>${options.none}</p>`
      }
      ${options.below ?? ''}
      <button type="button" class="fs-close" aria-label="Exit fullscreen" title="Exit fullscreen">
        ${icon('x', { size: 16, strokeWidth: 2.25 })}
      </button>
    </div>
    <ul hidden>
      ${sessions.map(
        (p) =>
          html`<li data-session="${String(p.number)}" data-session-src="${p.src}">${p.src}</li>`,
      )}
    </ul>
    <ul hidden>
      ${urls.map(
        (u) =>
          html`<li
            data-s="${String(u.session)}"
            data-at="${fragmentSeconds(u.ms)}"
            data-url="${u.url}"
          ></li>`,
      )}
    </ul>
    <ul hidden>
      ${reloads.map(
        (r) =>
          html`<li
            data-reload="${String(r.session)}"
            data-from="${fragmentSeconds(r.fromMs)}"
            data-to="${fragmentSeconds(r.toMs)}"
          ></li>`,
      )}
    </ul>
  </figure>`;
};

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

/** A step's icon for the fullscreen caption (`.fs-ico`, shown only there), or nothing. */
export const captionIcon = (step: Step) => {
  const kind = stepIcon[step.action];
  return kind ? html`<span class="fs-ico">${icon(kind, { size: 20 })}</span>` : '';
};

/** Steps that only check the page: left out of the walkthrough's script and of the caption. */
const checks: ReadonlySet<Step['action']> = new Set([
  'expectText',
  'expectNoText',
  'expectUrl',
  'expectLink',
]);

/**
 * The steps the walkthrough lists and the fullscreen caption names: what the run did. A case a
 * check decided says why in its own place instead.
 */
export const scriptSteps = (view: CaseView): ReadonlyArray<StepView> =>
  view.steps.filter((s) => !checks.has(s.step.action));

/**
 * For a page whose rows do not carry each step's data (the report's), every step the run did that
 * has a time on a video here, as a template the script reads (`<prefix>-steps`): its data for
 * the overlay (`stepData`) and its fullscreen caption, its icon and words.
 */
export const playedSteps = (
  prefix: string,
  views: ReadonlyArray<CaseView>,
  sessions: ReadonlyMap<number, string>,
) =>
  html`<template id="${`${prefix}-steps`}"
    >${views.flatMap((view) =>
      scriptSteps(view).flatMap((step) => {
        const data = stepData(view.entry, step, sessions);
        return data === ''
          ? []
          : [
              html`<span ${data}
                >${captionIcon(step.step)}${textParts(stepParts(step.step))}</span
              >`,
            ];
      }),
    )}</template
  >`;

/* Lucide's play and pause, filled, like the design's; one shows at a time (`.playing`). */
const playIcons = html`${icon('play', { size: 16, filled: true, className: 'i-play' })}${icon(
  'pause',
  { size: 16, filled: true, className: 'i-pause' },
)}`;

/* Enter and leave fullscreen; one shows at a time (`.out` while fullscreen). */
const fullIcon = html`${icon('maximize', { size: 18, strokeWidth: 2.25, className: 'i-full' })}${icon(
  'minimize',
  { size: 18, strokeWidth: 2.25, className: 'i-out' },
)}`;

/* Copy a link, and copied; one shows at a time (`.copied` once copied). */
const linkIcons = html`${icon('link', { size: 16, strokeWidth: 2.25, className: 'i-link' })}${icon(
  'check',
  { size: 16, strokeWidth: 2.25, className: 'i-copied' },
)}`;

/** A switch: a button whose state is `aria-pressed`. */
export const toggleButton = (id: string, label: Value, on: boolean) =>
  html`<button type="button" class="toggle" id="${id}" aria-pressed="${String(on)}">
    <span class="knob" aria-hidden="true"></span><span>${label}</span>
  </button>`;

/**
 * The two lines of controls: time, scrubber, length; then play, speed, the page's toggles and
 * fullscreen. One track per session, with what the page marks on it (`marks`, laid out in shares
 * of the session's length); the script shows the one playing. Hidden until the script runs.
 */
export const controlsBlock = (options: {
  readonly prefix: string;
  readonly bundle: ReportBundle;
  readonly sessions: ReadonlyArray<Playable>;
  readonly marks: (session: number, lengthMs: number | undefined) => Value;
  /** Whether a track shows how far the video has played (the walkthrough's). */
  readonly progress: boolean;
  readonly toggles: Value;
  /** At the end of the second line, after fullscreen (the report's collapse button). */
  readonly end?: Value;
  readonly label: string;
  /**
   * Whether the page is a local one (not hosted, as Cloud hosts its own): a link to a moment of it
   * opens only where it is served, which the link button says when it copies one.
   */
  readonly local: boolean;
}) => {
  const { prefix, bundle, sessions, marks, progress, toggles } = options;
  const first = sessions[0];
  const firstLength = first === undefined ? undefined : sessionLength(bundle, first.number);
  return html`<div class="controls" id="${`${prefix}-controls`}" hidden>
    <div class="line1">
      <span class="now">0:00</span>
      <div
        class="scrub"
        role="slider"
        tabindex="0"
        aria-label="${options.label}"
        aria-valuemin="0"
        aria-valuemax="${String(Math.round((firstLength ?? 0) / 1000))}"
        aria-valuenow="0"
      >
        ${sessions.map((p) => {
          const length = sessionLength(bundle, p.number);
          return html`<div
            class="track"
            data-s="${String(p.number)}"
            data-total="${length === undefined ? '0' : fragmentSeconds(length)}"
            ${p === first ? '' : html` hidden`}
          >
            ${marks(p.number, length)}${progress ? html`<span class="done"></span>` : ''}
          </div>`;
        })}
        <span class="head"></span>
      </div>
      <span class="total">${firstLength === undefined ? '0:00' : formatClock(firstLength)}</span>
    </div>
    <div class="line2">
      <button type="button" class="play" aria-label="Play">${playIcons}</button>
      <div class="speed" role="group" aria-label="Playback speed">
        ${[0.5, 1, 2, 4].map(
          (rate) =>
            html`<button
              type="button"
              data-rate="${String(rate)}"
              aria-pressed="${String(rate === 1)}"
            >
              ${rate}x
            </button>`,
        )}
      </div>
      ${toggles}
      <span class="link-box"
        ><button
          type="button"
          class="link"
          ${options.local ? html`data-local` : ''}
          aria-label="Copy a link"
          title="Copy a link"
          aria-haspopup="menu"
          aria-expanded="false"
        >
          ${linkIcons}</button
        ><span class="link-menu" role="menu" aria-label="Copy a link" hidden
          ><button type="button" role="menuitem" data-link="moment">
            Link to <span class="link-at">this moment</span></button
          ><button type="button" role="menuitem" data-link="start">
            Link to the whole video, from 0:00
          </button></span
        ><span class="link-said" role="status"></span
      ></span>
      <button type="button" class="full" aria-label="Fullscreen">${fullIcon}</button>${
        options.end ?? ''
      }
    </div>
  </div>`;
};

/** A share of a track, as a CSS percentage. */
export const share = (ms: number, of: number | undefined) =>
  of === undefined || of <= 0
    ? '0%'
    : `${Math.round(Math.max(0, Math.min(1, ms / of)) * 1e6) / 1e4}%`;

/**
 * The script both pages start with: the theme (set before anything is painted, kept where the
 * browser allows, and the menu bar's theme button, `THEME_BUTTON_JS`), the Share button (shown only on a page served over `http:`, as the local report server serves
 * it), where the sticky menu bar ends (`topEdge`), when the run started in the reader's
 * own time zone (`Nov 4, 2026 · 23:50`, with the full date and zone as its title), the prompt's
 * "Show full prompt" (offered only when it does not fit, measured again whenever the prompt's box
 * changes size and once the page's fonts have loaded; while open it stays, as "Show less"), and `player(prefix, hooks)`, which takes over the video:
 * custom controls, speed, a scrubber that seeks by pointer and by keys, fullscreen (of the video, or
 * of the element `full` names; where `inPage()` says so, or the browser has no fullscreen, that
 * element gets the class `focus` instead, the page laying itself out as fullscreen would without
 * taking the browser's screen, and Escape leaves it; its button turns into "Exit fullscreen"
 * while it is, a close button (`.fs-close`) at the video's top right corner leaves it too, and
 * `mode` hears whenever it is entered or left), the space bar, a click on the
 * video (plays or pauses it, as the play button does;
 * with `expand`, where `o.inPage()` says so (not merely for want of fullscreen), a click on the
 * video first lays it out that way and plays; the big play button only plays, in place),
 * the URL field (the last address recorded by the time shown; while the time shown is in a reload
 * of the session playing, the class `reloading` crossfades it to "Reloading page", whose icon spins
 * while the video plays, `still` pausing it), session videos (switched with
 * `load`, moving on to the next session when one ends) and a video that does not load (its note
 * takes the player's place, naming the file, while other sessions still play; its button copies
 * `videoFixPrompt` filled in with the file, the page's address, the browser and the error that file's video gave,
 * through the Clipboard API where the page is a secure context, else by selecting it in a text box
 * it shows, which also stays for the reader to copy by hand when the browser would not, until the note shows
 * for another file; a copy still pending then says nothing). `none` stops the
 * player for something chosen that has no video: the video pauses and the `-none` note takes its
 * place until the next `load`. While either note shows, `playing` says whether the video was
 * playing before, so what is chosen next plays on. A video that failed before the script ran is
 * handled as one that fails later, once `player` has returned and the page has the handle its
 * hooks use. The big play button over the video shows from the start until the video first plays
 * (by whatever control), and never after. Paused at a time before its session's first page loaded
 * (before the first address `urls` records, when the video shows a blank page: the page loads it
 * there with `data-start`, or `load` without playing), it shows the frame at that address instead,
 * while its clock, bar and hooks keep the time chosen, and playing starts from that time; any seek
 * ends it. A link to a moment, `#t=<seconds>` (with `&s=<session>`
 * for a session other than the first), opens the player there paused, never playing: the page
 * calls `jump()` once it is set up (it gives whether the address asked for a moment), and a
 * changed address does the same; the page's `jump(session, seconds)` hook, where it has one, does
 * the seeking. The link button under the video (`.link`) opens a menu (`.link-menu`: arrow keys,
 * Home and End move in it, Escape or a click elsewhere closes it) of two links: to the time shown,
 * or to the whole video (`#t=0`, the first session's start). The one chosen goes in the address
 * bar and is copied (the Clipboard API in a secure context, else the browser's copy
 * command; when neither copies, it says to copy the link from the address bar). On a local page
 * (`data-local`, every page not hosted) it also warns that the link opens only where the page is
 * served (only on this computer for a file or a loopback address, else only on devices that reach
 * its host while its report server runs), and, where the Share button shows, to share the run on
 * Screw Bugs Cloud for others. Plain ES2020; no backslashes, so it reads the same in the TypeScript source.
 */
export const PLAYER_JS = `const d=document,r=d.documentElement,K='screw-bugs-theme';
const still=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const topEdge=()=>{const b=d.querySelector('.menubar');return b?Math.max(0,b.getBoundingClientRect().bottom):0};
const pad=n=>String(n).padStart(2,'0');
const clock=s=>{s=Math.max(0,Math.floor(s||0));const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return(h?h+':'+pad(m):String(m))+':'+pad(s%60)};
let theme='system';try{theme=localStorage.getItem(K)||theme}catch(e){}r.dataset.theme=theme;
${THEME_BUTTON_JS}
${FEEDBACK_JS}
const chrome=()=>{
  feedback();
  d.querySelectorAll('.menubar .theme').forEach(b=>{themeCycle(b,K);b.hidden=false});
  if(location.protocol==='http:')d.querySelectorAll('a.share-btn').forEach(a=>{a.hidden=false});
  d.querySelectorAll('time.when[datetime]').forEach(e=>{
    const t=new Date(e.getAttribute('datetime'));if(isNaN(t.getTime()))return;const p={};
    try{new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(t).forEach(x=>{p[x.type]=x.value});
    const y=d.createElement('span');y.className='year';y.textContent=', '+p.year;
    e.replaceChildren(p.month+' '+p.day,y,' '+String.fromCharCode(183)+' '+p.hour+':'+p.minute);
    e.title=new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeStyle:'long'}).format(t)}catch(x){}
  });
  d.querySelectorAll('.prompt').forEach(p=>{
    const t=p.querySelector('.prompt-text'),b=p.querySelector('.prompt-more');if(!t||!b)return;
    const fits=()=>{if(!p.classList.contains('open'))b.hidden=t.scrollHeight<=t.clientHeight+1};
    fits();if(window.ResizeObserver)new ResizeObserver(fits).observe(t);if(d.fonts&&d.fonts.ready)d.fonts.ready.then(fits);
    b.addEventListener('click',()=>{const o=p.classList.toggle('open');b.textContent=o?'Show less':'Show full prompt';b.setAttribute('aria-expanded',String(o));fits()});
  });
};
const bare=u=>{const i=u.indexOf('://');return i<0?u:u.slice(i+3)};
${OVERLAY_JS}
const caption=(c,x)=>{if(!c)return;c.replaceChildren(...(x?[...x.childNodes].filter(n=>!(n instanceof Element&&n.classList.contains('wt-state'))).map(n=>n.cloneNode(true)):[]));c.hidden=!x};
const player=(p,o)=>{
  const v=d.getElementById(p+'-video'),fig=v.closest('.player'),note=d.getElementById(p+'-unloaded'),c=d.getElementById(p+'-controls'),url=d.getElementById(p+'-url');
  const srcs=new Map([...fig.querySelectorAll('[data-session-src]')].map(e=>[e.dataset.session,e.dataset.sessionSrc]));
  const order=[...srcs.keys()];
  const urls=[...fig.querySelectorAll('[data-url]')].map(e=>({s:e.dataset.s,t:Number(e.dataset.at),u:e.dataset.url}));
  const shows=(s,t)=>{const f=urls.find(x=>x.s===s);return f&&f.t>t+0.02?f.t:t};
  const rls=[...fig.querySelectorAll('[data-reload]')].map(e=>({s:e.dataset.reload,f:Number(e.dataset.from),t:Number(e.dataset.to)}));
  const dead=new Set(),errs=new Map(),empty=d.getElementById(p+'-none');let pre=null,shown=0,cur=v.dataset.session,down=null,held=false,ask=0,auto=false,rate=1,raf=0,drag=false;
  if(v.dataset.start!==undefined)pre=Number(v.dataset.start);
  const T=()=>pre===null?v.currentTime:pre;
  const play=c.querySelector('.play'),now=c.querySelector('.now'),total=c.querySelector('.total'),bar=c.querySelector('.scrub'),head=c.querySelector('.head'),tracks=[...c.querySelectorAll('.track')];
  v.removeAttribute('controls');c.hidden=false;
  const big=d.getElementById(p+'-start');
  if(big){big.hidden=false;big.addEventListener('click',()=>{v.play().catch(()=>{})});v.addEventListener('play',()=>big.remove(),{once:true})}
  const track=()=>tracks.find(t=>t.dataset.s===cur);
  const len=()=>{const t=track(),n=t?Number(t.dataset.total):0;return n>0?n:(isFinite(v.duration)?v.duration:0)};
  const paint=()=>{
    const L=len(),t=T(),f=L?Math.min(1,t/L):0,k=track(),w=v.currentTime;
    tracks.forEach(x=>{x.hidden=x!==k});head.style.left=(f*100)+'%';
    const done=k&&k.querySelector('.done');if(done)done.style.width=(f*100)+'%';
    now.textContent=clock(t);total.textContent=clock(L);
    bar.setAttribute('aria-valuemax',String(Math.round(L)));bar.setAttribute('aria-valuenow',String(Math.round(t)));bar.setAttribute('aria-valuetext',clock(t)+' of '+clock(L));
    play.classList.toggle('playing',!v.paused);play.setAttribute('aria-label',v.paused?'Play':'Pause');
    if(url){let u='';if(down!=='')for(const x of urls){if(x.s===cur&&x.t<=w+0.02)u=x.u}url.textContent=bare(u);const box=url.parentElement;box.title=u;box.classList.toggle('reloading',down===null&&rls.some(x=>x.s===cur&&w>=x.f&&w<x.t));box.classList.toggle('still',v.paused)}
  };
  const update=()=>{paint();if(o.tick)o.tick(T())};
  const frame=()=>{update();raf=v.paused?0:requestAnimationFrame(frame)};
  const show=s=>{if(down===null)held=!v.paused;down=s;v.pause();fig.classList.add('broken');c.hidden=true;if(empty)empty.hidden=true;if(note){++shown;note.hidden=false;const a=note.querySelector('a');if(a){a.href=srcs.get(s);a.textContent=srcs.get(s)}const ft=note.querySelector('.fix-text'),fd=note.querySelector('.fix-done');if(ft){ft.hidden=true;ft.value=''}if(fd)fd.textContent=''}if(o.broken)o.broken()};
  const fine=()=>{if(down===null)return;down=null;fig.classList.remove('broken');c.hidden=false;if(note)note.hidden=true;if(empty)empty.hidden=true;if(o.fine)o.fine()};
  const none=()=>{if(down===null)held=!v.paused;++ask;auto=false;down='';v.pause();fig.classList.add('broken');c.hidden=true;if(note)note.hidden=true;if(empty)empty.hidden=false;paint();if(o.broken)o.broken()};
  const playing=()=>down===null?!v.paused:held;
  const next=s=>order.slice(order.indexOf(s)+1).find(n=>!dead.has(n));
  const load=(s,t,go,a)=>{
    const my=++ask;auto=!!a;if(dead.has(s))return show(s);
    if(s!==cur||!v.currentSrc||v.error){cur=s;v.dataset.session=s;v.src=srcs.get(s);v.load()}
    const done=()=>{if(my!==ask)return;auto=false;fine();v.playbackRate=rate;const w=go?t:shows(s,t);pre=w>t?t:null;v.currentTime=w;update();if(go)v.play().catch(()=>{})};
    if(v.readyState>0)done();else v.addEventListener('loadedmetadata',done,{once:true});
  };
  const bad=()=>{const e=v.error;if(!e)return;dead.add(cur);errs.set(cur,'error code '+e.code+(e.message?': '+e.message:''));if(down==='')return;const n=auto?next(cur):undefined;if(n!==undefined)return load(n,0,true,true);auto=false;show(cur)};
  v.addEventListener('play',()=>{if(pre===null)return;const t=pre;pre=null;v.currentTime=t});
  ['timeupdate','seeked','loadedmetadata','pause','play','durationchange'].forEach(n=>v.addEventListener(n,update));
  v.addEventListener('play',()=>{if(!raf)raf=requestAnimationFrame(frame)});
  addEventListener('resize',update);
  v.addEventListener('error',bad);if(v.error)queueMicrotask(bad);
  const fix=d.getElementById(p+'-fix');
  if(fix){const box=fix.parentElement,ta=box.querySelector('.fix-text'),said=box.querySelector('.fix-done');
    fix.addEventListener('click',()=>{
      let t=ta.dataset.template||'';
      [['video',down?srcs.get(down)||'':''],['page',location.href],['browser',navigator.userAgent],['error',errs.get(down)||'nothing']].forEach(([k,x])=>{t=t.split('{'+k+'}').join(x)});
      const g=shown;ta.value=t;const ok=()=>{if(g!==shown)return;said.textContent='Copied. Paste it into your coding agent.'};
      const by=()=>{if(g!==shown)return;ta.hidden=false;ta.focus();ta.setSelectionRange(0,t.length);ta.scrollTop=0;let c=false;try{c=d.execCommand('copy')}catch(x){}if(c)ok();else said.textContent='Copy the prompt below.'};
      if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(t).then(ok,by);else by();
    })}
  v.addEventListener('ended',()=>{if(o.ended&&o.ended())return;const n=next(cur);if(n!==undefined)load(n,0,true,true)});
  play.addEventListener('click',()=>{if(v.paused)v.play().catch(()=>{});else v.pause()});
  v.addEventListener('click',()=>{if(down!==null)return;if(grow())v.play().catch(()=>{});else play.click()});
  c.querySelectorAll('[data-rate]').forEach(b=>b.addEventListener('click',()=>{rate=Number(b.dataset.rate);v.playbackRate=rate;v.defaultPlaybackRate=rate;c.querySelectorAll('[data-rate]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)))}));
  const seek=t=>{const L=len();t=Math.max(0,L?Math.min(L,t):t);pre=null;v.currentTime=t;if(o.seek)o.seek(t);update()};
  const at=e=>{const b=bar.getBoundingClientRect();return Math.max(0,Math.min(1,(e.clientX-b.left)/b.width))*len()};
  bar.addEventListener('pointerdown',e=>{if(e.button>0||down!==null)return;drag=true;bar.setPointerCapture(e.pointerId);seek(at(e))});
  bar.addEventListener('pointermove',e=>{if(drag)seek(at(e))});
  ['pointerup','pointercancel'].forEach(n=>bar.addEventListener(n,()=>{drag=false}));
  bar.addEventListener('keydown',e=>{
    const k=e.key,t=T(),by={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1,PageDown:-10,PageUp:10}[k];
    const to=by!==undefined?t+by:k==='Home'?0:k==='End'?len():null;if(to===null)return;e.preventDefault();seek(to);
  });
  const full=c.querySelector('.full'),screen=o.full||fig.querySelector('.screen');
  const api=!!(d.fullscreenEnabled&&screen.requestFullscreen),inPage=()=>!!o.inPage&&(o.inPage()||!api);
  const mark=()=>{const f=d.fullscreenElement===screen||screen.classList.contains('focus');full.classList.toggle('out',f);full.setAttribute('aria-label',f?'Exit fullscreen':'Fullscreen');if(o.mode)o.mode(f);update()};
  let back=0;const focus=on=>{if(on)back=scrollY;screen.classList.toggle('focus',on);scrollTo({top:on?0:back,behavior:'auto'});mark()};
  const grow=()=>{if(!o.expand||!o.inPage||!o.inPage()||d.fullscreenElement||screen.classList.contains('focus'))return false;focus(true);return true};
  if(!api&&!o.inPage)full.hidden=true;
  else{full.addEventListener('click',()=>{const f=screen.classList.contains('focus');if(d.fullscreenElement){d.exitFullscreen().catch(()=>{});if(f)focus(false)}else if(f)focus(false);else if(inPage())focus(true);else screen.requestFullscreen().catch(()=>{})});
  const fc=fig.querySelector('.fs-close');if(fc)fc.addEventListener('click',()=>{if(d.fullscreenElement)d.exitFullscreen().catch(()=>{});if(screen.classList.contains('focus'))focus(false)});
  d.addEventListener('fullscreenchange',mark);
  d.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&screen.classList.contains('focus')&&!d.querySelector('dialog[open]')){e.preventDefault();focus(false)}})}
  const first=order[0],sec=t=>String(Math.round(t*100)/100);
  const wanted=()=>{const q=new URLSearchParams(location.hash.slice(1)),a=q.get('t'),t=Number(a),s=q.get('s')||first;return a!==null&&a.trim()!==''&&isFinite(t)&&t>=0&&srcs.has(s)?{s,t}:null};
  const jump=()=>{const w=wanted();if(!w)return false;v.pause();if(o.jump)o.jump(w.s,w.t);else load(w.s,w.t,false);return true};
  addEventListener('hashchange',jump);
  const lk=c.querySelector('.link'),said=c.querySelector('.link-said'),lm=c.querySelector('.link-menu');let lt=0;
  const items=lm?[...lm.querySelectorAll('[role=menuitem]')]:[];
  const opened=()=>!!lm&&!lm.hidden;
  const shut=back=>{if(!opened())return;lm.hidden=true;lk.setAttribute('aria-expanded','false');if(back)lk.focus()};
  const place=()=>{const cb=c.getBoundingClientRect(),bb=lk.getBoundingClientRect(),w=lm.offsetWidth;lm.style.left=Math.max(0,Math.min(cb.width-w,bb.left+bb.width/2-cb.left-w/2))+'px';lm.style.bottom=(cb.bottom-bb.top+8)+'px'};
  const open=()=>{clearTimeout(lt);said.textContent='';lk.classList.remove('copied');const at=lm.querySelector('.link-at');if(at)at.textContent=clock(T());lm.hidden=false;lk.setAttribute('aria-expanded','true');place();items[0].focus()};
  if(lk&&lm){
    lk.addEventListener('click',()=>{if(opened())shut(true);else open()});
    lk.addEventListener('keydown',e=>{if((e.key==='ArrowDown'||e.key==='ArrowUp')&&!opened()){e.preventDefault();open();if(e.key==='ArrowUp')items[items.length-1].focus()}});
    lm.addEventListener('keydown',e=>{
      const i=items.indexOf(d.activeElement),k=e.key;
      if(k==='Escape'){e.preventDefault();e.stopPropagation();shut(true)}
      else if(k==='Tab')shut(false);
      else{const to=k==='ArrowDown'?i+1:k==='ArrowUp'?i-1:k==='Home'?0:k==='End'?items.length-1:null;if(to===null)return;e.preventDefault();items[(to+items.length)%items.length].focus()}
    });
    d.addEventListener('pointerdown',e=>{if(opened()&&!(e.target instanceof Node&&(lm.contains(e.target)||lk.contains(e.target))))shut(false)},true);
    addEventListener('resize',()=>{if(opened())place()});
    items.forEach(b=>b.addEventListener('click',()=>{shut(true);copy(b.dataset.link==='start')}));
  }
  const copy=whole=>{
    const t=whole?0:T(),h='t='+sec(t)+(!whole&&cur!==first?'&s='+cur:''),u=location.href.split('#')[0]+'#'+h;
    try{history.replaceState(history.state,'','#'+h)}catch(x){}
    const hn=location.hostname,here=location.protocol==='file:'||hn==='localhost'||hn==='[::1]'||hn.startsWith('127.'),cloud=!!d.querySelector('a.share-btn:not([hidden])');
    const warn=lk.hasAttribute('data-local')?(here?' It opens only on this computer.':' It opens only on devices that reach '+location.host+', while its report server runs.')+(cloud?' To share it with others, use Share to put the run on Screw Bugs Cloud.':''):'';
    const tell=(m,ok)=>{said.textContent=m+warn;said.classList.toggle('warn',!!warn);lk.classList.toggle('copied',ok);clearTimeout(lt);lt=setTimeout(()=>{said.textContent='';lk.classList.remove('copied')},ok&&!warn?2500:10000)};
    const ok=()=>tell(whole?'Link to the whole video copied.':'Link to '+clock(t)+' copied.',true);
    const by=()=>{const ta=d.createElement('textarea');ta.value=u;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.opacity='0';lk.parentElement.appendChild(ta);ta.select();let done=false;try{done=d.execCommand('copy')}catch(x){}ta.remove();lk.focus();if(done)ok();else tell('Copy the link from the address bar.',false)};
    if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(u).then(ok,by);else by();
  };
  d.addEventListener('keydown',e=>{if(e.key!==' '||down!==null||e.defaultPrevented||d.querySelector('dialog[open]')||e.target.closest('button,a,input,textarea,select,summary,[role=slider]'))return;e.preventDefault();play.click()});
  return {v,load,none,playing,update,len,jump,cur:()=>cur,down:()=>down,has:s=>srcs.has(s)};
};
`;
