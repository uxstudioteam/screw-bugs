import type { IconName } from './icons.js';
import { GITHUB_MARK } from './logos.js';
import { feedbackButton, feedbackLink } from './feedback.js';
import { brandMark, html, icon, Markup, REPO_URL, SITE_URL } from './markup.js';
import { formatDate } from './view.js';

/*
 * The menu bar of every page (the report, the walkthrough and the sign-in page's explainer): the
 * menu bar of screw-bugs Cloud's landing page, without its Sign in button. It is see-through, with
 * its ends in frosted capsules: the brand on the left; the links and the theme button on the right,
 * where the reports also put their Share button, in the place of Cloud's Sign in. A page may put
 * something in a third capsule in the middle (the reports: when the run started).
 */

/** The project on GitHub, as the menu bar names it: `owner/name`. */
export const REPO = REPO_URL.replace('https://github.com/', '');

/**
 * Where a page's Share button starts sharing its run on screw-bugs Cloud: a route of the local
 * report server (`src/cli/share.ts`), by absolute path, so it is the server the page came from.
 */
export const SHARE_START_PATH = '/.screw-bugs/share/start';

/**
 * Where a page opened over `https:` asks whether a report server that can share it served it, with
 * its own origin (`?origin=`): an image when so (`src/cli/share.ts`), since the page's policy lets
 * it load an image from its own server but connect nowhere.
 */
export const SHARE_READY_PATH = '/.screw-bugs/share/ready';

/**
 * The Share button, in the place of Cloud's Sign in button: a link to the report server's start of
 * a share. Hidden until the page's script (`SHARE_BUTTON_JS`) finds that a report server served
 * the page: opened from disk or on another host, there is no server to share it.
 */
export const shareButton = (jobId: string) =>
  html`<a
    class="share-btn"
    href="${`${SHARE_START_PATH}?run=${encodeURIComponent(jobId)}`}"
    title="Share this report on Screw Bugs Cloud: a link anyone can open for 7 days"
    hidden
    >${icon('share', { size: 16 })}<span class="share-word">Share</span></a
  >`;

/**
 * `shareShown()`: shows the Share button of a page a report server served. Over `http:` at once,
 * as only a report server serves it so. Over `https:` it may be any host, or a proxy the server
 * does not know of (which refuses a share's posts, by their `Origin`), so only once the server
 * says sharing works at the page's own origin (`SHARE_READY_PATH`). A page without the button
 * (Cloud's) asks nothing.
 */
export const SHARE_BUTTON_JS = `const shareShown=()=>{
  const a=document.querySelectorAll('a.share-btn'),show=()=>a.forEach(x=>{x.hidden=false});
  if(!a.length)return;
  if(location.protocol==='http:')show();
  else if(location.protocol==='https:'){const i=new Image();i.onload=show;i.src='${SHARE_READY_PATH}?origin='+encodeURIComponent(location.origin)}
};`;

/**
 * The account button of a report screw-bugs Cloud hosts (`RenderOptions.account`), beside Feedback
 * and styled like it: "Sign in" (to Cloud, then to the reader's shares) until the page's script
 * (`ACCOUNT_SCRIPT`) finds the reader signed in there, then "My shares". `origin` is a checked
 * `FeedbackOrigin`.
 */
export const accountButton = (origin: string) =>
  html`<a
    class="acct-btn"
    id="acct"
    href="${`${origin}/sign-in?next=%2Fshares`}"
    data-origin="${origin}"
    >${icon('circle-user', { size: 16 })}<span class="acct-word">Sign in</span></a
  >`;

/**
 * The account button's script (a page's second script, only on a page with the button, allowed by
 * its own hash): it asks Cloud whether the reader is signed in (`GET <origin>/api/report-viewer`
 * with Cloud's cookies, answering `{ "signedIn": boolean }`), and when so links the reader's shares
 * as "My shares". Anything else (no answer, an error, another answer) leaves "Sign in".
 */
export const ACCOUNT_SCRIPT = `(()=>{const a=document.getElementById('acct');if(!a||!window.fetch)return;const o=a.dataset.origin;fetch(o+'/api/report-viewer',{credentials:'include'}).then(r=>r.ok?r.json():null).then(j=>{if(j&&j.signedIn===true){a.href=o+'/shares';a.querySelector('.acct-word').textContent='My shares'}}).catch(()=>{})})();`;

/** The account button's styles: the Feedback button's (see `feedbackStyles`), as a link. */
export const accountStyles = /* css */ `
.menubar .ends a.acct-btn:not(.share-btn) { display: inline-flex; align-items: center; gap: 6px; flex: none; height: 32px; padding: 0 12px; box-sizing: border-box; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--l-text, var(--text)); font: 500 12px/16px var(--sans); letter-spacing: -0.02em; text-decoration: none; white-space: nowrap; }
.menubar .ends a.acct-btn:not(.share-btn):hover { background: var(--subtle-hover); color: var(--l-text, var(--text)); }
.menubar .ends a.acct-btn:not(.share-btn):focus-visible { outline: none; box-shadow: var(--focus); }
@media (max-width: 639px) {
  .menubar .ends a.acct-btn:not(.share-btn) { width: 32px; padding: 0; justify-content: center; }
  .menubar .acct-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  /* The report's phone bar keeps Share's word; beside this button, Share too is by its icon alone,
     so the date keeps its room, a circle as tall as the other two. */
  .menubar.lean .ends .share-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .menubar.lean .ends .share-btn { width: 32px; height: 32px; padding: 0; }
}
/* With three buttons the date needs more room: the brand goes by its bug alone below 400 px, not
   only below 380 (the lean bar's own rule), so a long date in a fallback font still fits. */
@media (max-width: 399px) {
  .menubar.lean a.brand :is(.brand-name, .beta) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .menubar.lean a.brand { padding: 0 4px; }
}
@media print { .menubar .acct-btn { display: none !important; } }
`;

/**
 * The theme button: light, dark or the system's, in turn, as on Cloud's menu bar; it shows the
 * current one (`THEME_BUTTON_JS` names it and switches). `hidden` until a script shows it, where a
 * page's script may not run.
 */
export const themeButton = (hidden: boolean) =>
  html`<button
    class="theme"
    type="button"
    aria-label="Theme from system. Switch to light theme"
    title="Theme from system"
    ${hidden ? new Markup('hidden') : ''}
  >
    <span class="t-system">${icon('monitor', { size: 16 })}</span
    ><span class="t-light">${icon('sun', { size: 16 })}</span
    ><span class="t-dark">${icon('moon', { size: 16 })}</span>
  </button>`;

/**
 * The script of the theme button (`themeButton`): `themeCycle(button, key)` names the theme it
 * shows and, on a click, moves to the next one, kept under `key` in `localStorage` where the browser
 * allows (none: not kept). The favicon (`#favicon`, where the page has its own) follows it. Plain ES2020, without backslashes, for the pages' scripts to include.
 */
export const THEME_BUTTON_JS = `const themeCycle=(b,key)=>{
  const r=document.documentElement,T=['light','dark','system'],N={light:'Light theme',dark:'Dark theme',system:'Theme from system'};
  const at=()=>{const i=T.indexOf(r.dataset.theme);return i<0?2:i};
  const show=()=>{const i=at(),f=document.getElementById('favicon'),h=f&&f.dataset[T[i]];if(h)f.href=h;b.setAttribute('aria-label',N[T[i]]+'. Switch to '+N[T[(i+1)%3]].toLowerCase());b.title=N[T[i]]};
  show();
  b.addEventListener('click',()=>{const m=T[(at()+1)%3];r.dataset.theme=m;if(key)try{localStorage.setItem(key,m)}catch(e){}show()});
};`;

/**
 * A link in the right capsule: an icon (`.logo` or Lucide's), then its words, underlined in the
 * mono face, as Cloud's GitHub link. The words show from `from` px wide; below, the icon alone,
 * named by `aria-label`.
 */
const endLink = (
  href: string,
  mark: Markup,
  words: string,
  from: 640 | 1280,
  extra: { readonly className?: string; readonly label?: string; readonly external?: boolean },
) =>
  html`<a
    class="${extra.className}"
    href="${href}"
    ${extra.external ? new Markup('target="_blank" rel="noopener noreferrer"') : ''}
    aria-label="${extra.label ?? words}"
    >${mark}<span class="${`words from-${from}`}">${words}</span></a
  >`;

/** The project on GitHub, by its mark; `owner/name` beside it from `from` px wide. */
export const githubLink = (from: 640 | 1280) =>
  endLink(REPO_URL, new Markup(GITHUB_MARK), REPO, from, {
    className: 'gh',
    label: `${REPO} on GitHub`,
    external: true,
  });

/** A link to another page of the run (report ↔ walkthrough), by its icon and name. */
export const pageLink = (href: string, name: string, mark: IconName, from: 640 | 1280) =>
  endLink(href, icon(mark, { size: 16 }), name, from, { className: 'page' });

/**
 * The bar: the brand (a link to the website, with its "Beta" pill: screw-bugs is in beta), the middle
 * capsule when there is one, and the right capsule (`ends`). On a phone the pill goes with the name,
 * except on the report's lean bar, which below 480 px keeps the bug and the pill without the name. `className` adds the page's own classes to the header.
 */
export const menuBar = (options: {
  readonly middle?: Markup;
  readonly ends: Markup;
  readonly className?: string;
}) =>
  html`<header class="${`menubar ${options.className ?? ''}`.trim()}">
    <a class="brand capsule" href="${SITE_URL}" target="_blank" rel="noopener noreferrer"
      >${brandMark}<span class="brand-name">screw bugs</span><span class="beta">Beta</span></a
    >
    ${options.middle ? html`<div class="mid capsule">${options.middle}</div>` : ''}
    <nav class="ends capsule" aria-label="Links">${options.ends}</nav>
  </header>`;

/** `Nov 4, 2026 · 23:50 UTC` with its year in a span, which a phone leaves out. */
const yearApart = (date: string) => {
  const parts = /^(.+?)(, \d{4})( .*)$/.exec(date);
  return parts ? html`${parts[1]}<span class="year">${parts[2]}</span>${parts[3]}` : date;
};

/**
 * The reports' bar (the report's and the walkthrough's): when the run started in the middle, in UTC
 * and saying so until the page's script puts it in the reader's own time (see `PLAYER_JS`); on the
 * right the other page of the run (`other`, when there is one), the project's GitHub, the theme
 * button, the Feedback button or link when the page has one (`feedback`, see `feedback.ts`), the account
 * button when a hosted report has one (`account`, a Cloud origin, see `accountButton`) and, unless
 * `share` is false (`RenderOptions.share`), the Share button (see `shareButton`). The theme button,
 * Feedback and Share wait for the script.
 */
export const topBar = (
  startedAt: string,
  jobId: string,
  other: { readonly href: string; readonly name: string; readonly icon: IconName } | undefined,
  share: boolean,
  /** The Feedback button (`'form'`), the link to the project's issues (`'issues'`) or none. */
  feedback: 'form' | 'issues' | undefined,
  /** `lean` (the report's): GitHub by its mark alone; on a phone the brand, the date and Share. */
  variant?: 'lean',
  account?: string,
) =>
  menuBar({
    className: `with-mid solid${variant ? ` ${variant}` : ''}`,
    middle: html`<time class="when" datetime="${startedAt}"
      >${yearApart(formatDate(startedAt))}</time
    >`,
    ends: html`${other ? pageLink(other.href, other.name, other.icon, 640) : ''}${githubLink(1280)}${themeButton(true)}${feedback === 'form' ? feedbackButton : feedback === 'issues' ? feedbackLink : ''}${account === undefined ? '' : accountButton(account)}${share ? shareButton(jobId) : ''}`,
  });

/**
 * The bar's styles, in the landing's own colors (`--l-*`, which differ a little from the reports'),
 * its sizes and breakpoints: 56 px tall, 72 px from 768 px wide; capsules 40 px tall, the page's
 * background at 70 % over a 12 px blur. The three capsules sit in a grid, the middle one centered
 * between the ends; on a phone (below 640 px) the right capsule keeps only icons and the middle one
 * only the date's shortest form (see `topBar`), so the bar stays one row down to 360 px.
 */
export const menuBarStyles = /* css */ `
.menubar { --l-text: #303030; --l-muted: #636363; --l-icon: #000000; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .menubar { --l-text: #eceeec; --l-muted: #afb5ad; --l-icon: #eceeec; } }
:root[data-theme="dark"] .menubar { --l-text: #eceeec; --l-muted: #afb5ad; --l-icon: #eceeec; }
.menubar { position: sticky; top: 0; z-index: 10; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8px; height: 56px; padding: 0 12px; background: transparent; font: 600 12px/16px var(--sans); letter-spacing: -0.03em; color: var(--l-text); }
.capsule { display: flex; align-items: center; height: 40px; box-sizing: border-box; border-radius: 999px; background: color-mix(in srgb, var(--bg) 70%, transparent); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
.menubar .brand { grid-column: 1; justify-self: start; gap: 8px; padding: 0 16px 0 12px; white-space: nowrap; color: inherit; text-decoration: none; }
.menubar .brand .beta { display: inline-block; margin-left: -2px; padding: 0 6px; border: 1px solid var(--pill-border); border-radius: 999px; background: var(--subtle); color: var(--muted); font: 500 12px/16px var(--sans); letter-spacing: -0.02em; }
.menubar .mid { grid-column: 2; min-width: 0; padding: 0 16px; font: 400 12px/16px var(--mono); letter-spacing: -0.038em; white-space: nowrap; }
.menubar .ends { grid-column: 3; justify-self: end; flex: none; gap: 6px; padding: 4px 4px 4px 12px; }
.menubar .ends a:not(.share-btn) { display: inline-flex; align-items: center; gap: 6px; font: 400 12px/16px var(--mono); letter-spacing: -0.038em; color: inherit; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
.menubar .ends a:not(.share-btn):hover { color: var(--l-muted); }
.menubar .ends .logo, .menubar .ends .icon { width: 16px; height: 16px; }
.menubar .ends .page .icon { color: var(--l-icon); }
.menubar .gh .logo path { fill: var(--l-icon); }
.menubar .from-640, .menubar .from-1280 { display: none; }
.menubar .theme { display: grid; place-items: center; flex: none; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--l-text); cursor: pointer; }
.menubar .theme:hover { background: color-mix(in srgb, var(--l-text) 8%, transparent); }
.menubar .theme .t-light, .menubar .theme .t-dark, :root[data-theme="light"] .menubar .theme .t-system, :root[data-theme="dark"] .menubar .theme .t-system { display: none; }
:root[data-theme="light"] .menubar .theme .t-light, :root[data-theme="dark"] .menubar .theme .t-dark { display: block; }
.menubar .share-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; height: 32px; padding: 0 16px; border-radius: 999px; background: var(--accent); color: var(--on-accent); font: 500 16px/20px var(--sans); letter-spacing: -0.02em; text-decoration: none; white-space: nowrap; }
.menubar .share-btn:hover { filter: brightness(.95); }
/* Three capsules on a phone: the brand by its bug alone, the date without its year, Share by its
   icon (each still named for screen readers). */
@media (max-width: 639px) {
  .menubar.with-mid .brand { padding: 0 8px; }
  .menubar.with-mid :is(.brand-name, .beta, .share-word) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .menubar.with-mid .share-btn { width: 32px; padding: 0; }
  /* Icon-only links get the theme button's 32 px cell, a target a finger can hit, with the
     capsule's padding and gaps taken in by as much, so it stays as wide. */
  .menubar.with-mid .ends { gap: 0; padding-left: 4px; }
  .menubar.with-mid .ends a:not(.share-btn) { justify-content: center; width: 32px; height: 32px; border-radius: 999px; }
  .menubar .when .year { display: none; }
}
/* The reports' bar is sticky over a dense page: it keeps the page's background behind it, so no
   text runs between the capsules (the sign-in page's, over a page that does not scroll under it,
   stays see-through). */
.menubar.solid { background: var(--bg); }
@media (min-width: 400px) { .menubar .ends { gap: 8px; } }
@media (min-width: 640px) { .menubar .from-640 { display: inline; } .menubar .share-btn { padding: 0 20px; } }
@media (min-width: 768px) { .menubar { height: 72px; padding: 0 32px; } .menubar .ends { gap: 12px; } .menubar .share-btn { padding: 0 28px; } }
@media (min-width: 1280px) { .menubar .from-1280 { display: inline; } }
/* The report's lean bar: the project's GitHub by its mark alone; on a phone the brand's name, the
   date and Share with its word, and none of the links or the theme button. */
.menubar.lean .gh .words { display: none; }
@media (max-width: 639px) {
  .menubar.lean :is(.brand-name, .beta, .share-word) { position: static; width: auto; height: auto; overflow: visible; clip: auto; }
  .menubar.lean .brand { padding: 0 12px 0 4px; gap: 6px; }
  .menubar.lean .page, .menubar.lean .gh, .menubar.lean .theme { display: none !important; }
  .menubar.lean .share-btn { width: auto; height: 28px; padding: 0 14px; gap: 6px; font-size: 16px; }
  /* Its buttons each stand on their own (Feedback, Sign in, Share), so they keep a gap. */
  .menubar.lean .ends { gap: 6px; padding: 4px; }
}
/* Below 480 px the name and the pill do not both fit beside the date and the buttons: the bug and
   the pill, the name only for screen readers. */
@media (max-width: 479px) {
  .menubar.lean .brand-name { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
}
/* Narrower than the phone design, the brand by its bug alone, so the date and Share keep room. */
@media (max-width: 379px) {
  .menubar.lean :is(.brand-name, .beta) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .menubar.lean .brand { padding: 0 4px; }
}
@media print { .menubar .theme, .menubar .share-btn { display: none; } }
`;
