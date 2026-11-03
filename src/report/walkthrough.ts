import { clampBox } from '../core/index.js';
import { type CaseEntry, type ReportBundle, runFiles, type Shot } from '../schema/index.js';
import { badge, html, icon, Markup, safeRelative, textParts, themeSwitch } from './markup.js';
import { cspHash } from './sha256.js';
import { styles } from './styles.js';
import {
  type CaseView,
  caseViews,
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
 */
export const WALKTHROUGH_SCRIPT = `(()=>{const d=document,r=d.documentElement,k='screw-bugs-theme';const set=m=>{r.dataset.theme=m;d.querySelectorAll('[data-theme-set]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeSet===m)))};let m='system';try{m=localStorage.getItem(k)||m}catch(e){}r.dataset.theme=m;const still=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;d.addEventListener('DOMContentLoaded',()=>{set(r.dataset.theme);const th=d.getElementById('theme');if(th)th.hidden=false;d.addEventListener('click',e=>{const b=e.target.closest('[data-theme-set]');if(!b)return;set(b.dataset.themeSet);try{localStorage.setItem(k,b.dataset.themeSet)}catch(e){}});const v=d.getElementById('wt-video');if(!v)return;const w=d.querySelector('.wt'),fig=v.closest('.wt-player'),panel=d.getElementById('wt-script'),box=d.getElementById('wt-box'),note=d.getElementById('wt-unloaded');const srcs=new Map([...d.querySelectorAll('[data-session-src]')].map(e=>[e.dataset.session,e.dataset.sessionSrc]));const order=[...srcs.keys()];const steps=[...d.querySelectorAll('.wt-step[data-t]')];const dead=new Set();let cur=v.dataset.session,on=null,down=null,ask=0,auto=false;w.classList.add('live');const hide=()=>{box.hidden=true};const show=s=>{down=s;v.pause();hide();w.classList.remove('live');fig.classList.add('broken');if(note){note.hidden=false;const a=note.querySelector('a');if(a){a.href=srcs.get(s);a.textContent=srcs.get(s)}}};const fine=()=>{if(down===null)return;down=null;fig.classList.remove('broken');w.classList.add('live');if(note)note.hidden=true};const next=s=>order.slice(order.indexOf(s)+1).find(n=>!dead.has(n));const draw=t=>{if(down!==null||!on||!on.dataset.box||t<Number(on.dataset.b0)||t>Number(on.dataset.b1))return hide();const vw=v.videoWidth,vh=v.videoHeight,cw=v.clientWidth,ch=v.clientHeight;if(!vw||!vh||!cw||!ch)return hide();const [x,y,bw,bh]=on.dataset.box.split(' ').map(Number);const s=Math.min(cw/vw,ch/vh),ox=v.offsetLeft+(cw-vw*s)/2,oy=v.offsetTop+(ch-vh*s)/2;box.style.left=ox+x*vw*s+'px';box.style.top=oy+y*vh*s+'px';box.style.width=bw*vw*s+'px';box.style.height=bh*vh*s+'px';box.querySelector('span').textContent=on.dataset.label||'';box.hidden=false};const update=()=>{const t=v.currentTime;let a=null;for(const s of steps){if(s.dataset.s===cur&&Number(s.dataset.t)<=t+0.02)a=s}if(a!==on){if(on){on.classList.remove('on');on.removeAttribute('aria-current');on.closest('.wt-case').classList.remove('on')}on=a;if(a){a.classList.add('on');a.setAttribute('aria-current','step');a.closest('.wt-case').classList.add('on');const p=panel.getBoundingClientRect(),q=a.getBoundingClientRect();if(q.top<p.top||q.bottom>p.bottom)panel.scrollBy({top:q.top-p.top-p.height/3,behavior:still()?'auto':'smooth'})}}draw(t)};let raf=0;const tick=()=>{update();raf=v.paused?0:requestAnimationFrame(tick)};['timeupdate','seeked','loadedmetadata','pause'].forEach(n=>v.addEventListener(n,update));v.addEventListener('play',()=>{if(!raf)raf=requestAnimationFrame(tick)});addEventListener('resize',update);const load=(s,t,play,a=false)=>{const my=++ask;auto=a;if(dead.has(s))return show(s);if(s!==cur||!v.currentSrc||v.error){cur=s;v.dataset.session=s;v.src=srcs.get(s);v.load()}const go=()=>{if(my!==ask)return;auto=false;fine();v.currentTime=t;update();if(play)v.play().catch(()=>{})};if(v.readyState>0)go();else v.addEventListener('loadedmetadata',go,{once:true})};const bad=()=>{if(!v.error)return;dead.add(cur);const n=auto?next(cur):undefined;if(n!==undefined)return load(n,0,true,true);auto=false;show(cur)};v.addEventListener('error',bad);if(v.error)bad();v.addEventListener('ended',()=>{const n=next(cur);if(n!==undefined)load(n,0,true,true)});d.addEventListener('click',e=>{const a=e.target.closest('a[data-t]');if(!a||!srcs.has(a.dataset.s))return;e.preventDefault();if(fig.getBoundingClientRect().bottom<0)fig.scrollIntoView({block:'start',behavior:still()?'auto':'smooth'});load(a.dataset.s,Number(a.dataset.t),true)})})})();`;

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
            acted on, measured as it ran; none is drawn where it was not measured.
          </p>
        </div>
      </body>
    </html> `;
  return page.value;
};
