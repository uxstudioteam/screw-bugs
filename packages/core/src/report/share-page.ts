import { favicon, html, icon, Markup, webFonts } from './markup.js';
import { githubLink, menuBar, THEME_BUTTON_JS, themeButton } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { styles } from './styles.js';

/*
 * The pages of the Share button's routes on the local report server (`src/cli/share.ts`): asking
 * before a share, the pairing code to type on Screw Bugs Cloud, the upload's progress, and what
 * went wrong. In the reports' look: their menu bar, tokens and type, one card in the middle.
 *
 * Their one script (`SHARE_PAGE_SCRIPT`, allowed by its hash) keeps the theme the reports keep,
 * copies the pairing code (`navigator.clipboard`, which an `http:` tailnet address does not have,
 * else a selected text area; also when the person opens Cloud's confirm page from the page, so
 * they only paste it there; never in that link, where anyone's link could carry a code), and moves the page on: a page with `data-refresh` reloads after that
 * many seconds; the pairing code's page (`data-phase="pairing"`) asks for itself again every
 * `data-wait` seconds and reloads only once it is no longer the code (so a copy or a selection is
 * not lost every few seconds). Without the script, a meta refresh does both.
 *
 * The upload's page (`data-phase="following"`) follows the share live instead: it asks how it is
 * going (`status`, as JSON) and shows the screenshot going up right now. While the server prepares
 * the share, it makes the screenshots smaller: it fetches each one (`source`), encodes it as WebP
 * at its own size and hands it back (`encoded`), or hands back nothing when it cannot (an empty
 * body: a browser without a WebP encoder, such as Safari, or one that fails). The upload never
 * needs the page; it goes on with the original files when the page is closed or has no script.
 */

/** The quality the upload's page encodes screenshots with (0 to 1). */
export const SHARE_WEBP_QUALITY = 0.8;

/** How often the upload's page asks how the share is going, in milliseconds. */
export const SHARE_POLL_MS = 500;

/** Plain ES2020, without backslashes. */
export const SHARE_PAGE_SCRIPT = `(() => {
  const d = document, r = d.documentElement, K = 'screw-bugs-theme';
  let theme = 'system'; try { theme = localStorage.getItem(K) || theme; } catch (e) {} r.dataset.theme = theme;
  ${THEME_BUTTON_JS}
  const t = d.querySelector('.menubar .theme'); if (t) { themeCycle(t, K); t.hidden = false; }
  const c = d.getElementById('copy');
  if (c) {
    const label = c.querySelector('.copy-label'), was = label.textContent, code = c.dataset.code;
    let timer;
    c.hidden = false;
    const said = (ok) => {
      label.textContent = ok ? 'Copied' : 'Select the code to copy it';
      c.classList.toggle('copied', ok);
      clearTimeout(timer);
      timer = setTimeout(() => { label.textContent = was; c.classList.remove('copied'); }, 2000);
    };
    // A selected text area, copied at once: the only way on an http: tailnet address, which has
    // no navigator.clipboard, and one that needs nothing after the click (such as the focus a
    // newly opened tab takes away).
    const selected = () => {
      const a = d.createElement('textarea');
      a.value = code; a.setAttribute('readonly', ''); a.style.position = 'fixed'; a.style.opacity = '0';
      d.body.append(a); a.select();
      let ok = false;
      try { ok = d.execCommand('copy'); } catch (e) {}
      a.remove();
      return ok;
    };
    c.addEventListener('click', async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(code); ok = true; } catch (e) {}
      said(ok || selected());
    });
    // Opening Cloud copies the code too, so it only needs pasting there. The link opens as it
    // would anyway (a new tab); the copy never holds it up, and a copy that fails says nothing.
    const o = d.getElementById('open');
    if (o) o.addEventListener('click', () => {
      if (selected()) return said(true);
      try { navigator.clipboard.writeText(code).then(() => said(true), () => {}); } catch (e) {}
    });
  }
  const b = d.body.dataset;
  if (b.refresh) setTimeout(() => location.reload(), Number(b.refresh) * 1000);
  if (b.wait) {
    const tick = async () => {
      try {
        const res = await fetch(location.href, { redirect: 'manual', cache: 'no-store' });
        if (res.type === 'opaqueredirect' || res.status !== 200) return location.reload();
        // The page's own phase, read from its body (the text also holds this script).
        const next = new DOMParser().parseFromString(await res.text(), 'text/html').body;
        if (next.dataset.phase !== 'pairing') return location.reload();
      } catch (e) {}
      setTimeout(tick, Number(b.wait) * 1000);
    };
    setTimeout(tick, Number(b.wait) * 1000);
  }
  if (b.phase === 'following') {
    const ask = (route, path) =>
      route + '?state=' + encodeURIComponent(b.state) +
      (path === undefined ? '' : '&path=' + encodeURIComponent(path));
    const text = d.getElementById('text'), bar = d.getElementById('bar');
    const shot = d.getElementById('shot'), name = d.getElementById('name');
    let shown;
    const show = (path) => {
      if (path === shown) return;
      shown = path;
      name.textContent = path === undefined ? '' : path;
      if (path !== undefined && /[.](png|jpe?g|webp)$/i.test(path)) {
        shot.src = '/' + encodeURIComponent(b.run) + '/' + path.split('/').map(encodeURIComponent).join('/');
        shot.hidden = false;
      } else {
        shot.hidden = true;
        shot.removeAttribute('src');
      }
    };
    const say = (sentence, done, total) => {
      text.textContent = sentence;
      if (total > 0) { bar.max = total; bar.value = done; } else bar.removeAttribute('value');
    };
    const webp = async (blob) => {
      const bitmap = await createImageBitmap(blob);
      try {
        if (typeof OffscreenCanvas === 'function') {
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
          return await canvas.convertToBlob({ type: 'image/webp', quality: ${SHARE_WEBP_QUALITY} });
        }
        const canvas = d.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
        return await new Promise((done) => canvas.toBlob(done, 'image/webp', ${SHARE_WEBP_QUALITY}));
      } finally {
        bitmap.close();
      }
    };
    // Each screenshot once, one at a time; anything that goes wrong hands back nothing, and the
    // original goes up instead. A 410 means the server stopped waiting.
    let encoding = false;
    const encode = async (files) => {
      encoding = true;
      for (const file of files) {
        show(file.path);
        let made = null;
        try {
          const source = await fetch(ask(b.source, file.path), { cache: 'no-store' });
          if (source.ok) {
            const blob = await webp(await source.blob());
            if (blob && blob.type === 'image/webp' && blob.size < file.size) made = blob;
          }
        } catch (e) {}
        let answer;
        try {
          answer = await fetch(ask(b.encoded, file.path), {
            method: 'POST',
            headers: { 'content-type': 'image/webp' },
            body: made || new Blob([]),
          });
        } catch (e) {
          return;
        }
        if (answer.status === 410) return;
      }
    };
    const poll = async () => {
      let status;
      try {
        const answer = await fetch(ask(b.status), { cache: 'no-store' });
        if (answer.status !== 200) return location.reload();
        status = await answer.json();
      } catch (e) {
        return setTimeout(poll, ${SHARE_POLL_MS} * 4);
      }
      if (status.phase === 'preparing') {
        say('Making the screenshots smaller: ' + status.settled + ' of ' + status.files.length + '.', status.settled, status.files.length);
        if (!encoding) encode(status.files);
      } else if (status.phase === 'uploading') {
        say(
          status.total === 0
            ? 'Uploading the report…'
            : 'Uploading screenshots and videos: ' + status.done + ' of ' + status.total + '.',
          status.done,
          status.total,
        );
        show(status.current[status.current.length - 1]);
      } else return location.reload();
      setTimeout(poll, ${SHARE_POLL_MS});
    };
    poll();
  }
})();`;

/**
 * The pages' policy: their own styles and script, the fonts, nothing else; never in a frame. A
 * page with a form may post it to this server, then follow its redirect to `formTo` (Cloud).
 */
export const sharePageCsp = (formTo?: string) =>
  "default-src 'none'; img-src 'self' data:; font-src https://fonts.gstatic.com; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; " +
  `script-src ${cspHash(SHARE_PAGE_SCRIPT)}; connect-src 'self'; base-uri 'none'; ` +
  "frame-ancestors 'none'; " +
  (formTo === undefined ? "form-action 'none'" : `form-action 'self' ${formTo}`);

const sharePageStyles = /* css */ `
html, body { height: 100%; }
body { display: flex; flex-direction: column; margin: 0; background: var(--bg); color: var(--text); font: var(--t-body); }
main { display: flex; flex: 1; align-items: center; justify-content: center; padding: 24px 16px 88px; }
.card { box-sizing: border-box; width: 420px; max-width: 100%; padding: 40px 40px 32px; border: 1px solid var(--border); border-radius: 28px; background: var(--panel); text-align: center; }
.card h1 { margin: 0 0 16px; font: 700 24px/30px var(--sans); letter-spacing: -0.7px; }
.card p { margin: 0 0 16px; font: var(--t-body-lg); color: var(--muted); }
.card.failed h1 { color: var(--fail-text); }
.code { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px; margin: 28px 0; }
.code output { font: 500 32px/40px var(--mono); letter-spacing: 0.08em; color: var(--text); white-space: nowrap; user-select: all; }
@media (max-width: 479px) { .card { padding: 32px 20px 24px; } }
.acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; margin-top: 28px; }
.acts form { margin: 0; }
.pill { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 16px; border: 0; border-radius: 999px; font: var(--t-control); text-decoration: none; cursor: pointer; }
.pill.primary { background: var(--accent); color: var(--on-accent); font-weight: 500; }
.pill.primary:hover { filter: brightness(.95); }
.pill.quiet { background: var(--subtle); color: var(--text); }
.pill.quiet:hover { background: var(--subtle-hover); }
.pill.copied { background: var(--accent-subtle); }
.pill .i-copy, .pill .i-check { display: inline-flex; }
.pill .i-check, .pill.copied .i-copy { display: none; }
.pill.copied .i-check { display: inline-flex; }
.pill .icon { width: 16px; height: 16px; }
.pill:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.follow progress { display: block; width: 100%; height: 6px; margin: 4px 0 20px; accent-color: var(--accent); }
.follow figure { margin: 0; }
.follow img { display: block; width: 100%; max-height: 40vh; object-fit: contain; object-position: center top; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); }
.follow figcaption { margin-top: 8px; font: 12px/16px var(--mono); color: var(--muted); overflow-wrap: anywhere; }
`;

export interface SharePage {
  readonly title: string;
  /** Plain text under the title. */
  readonly text: string;
  /** A failure: the title in the failure color. */
  readonly failed?: boolean;
  /** A pairing code to show large, with a Copy button; the page then waits for it to be used. */
  readonly code?: string;
  /** How often the code's page asks whether it moved on, in seconds. */
  readonly wait?: number;
  /** A link to open in a new tab, as the main button. */
  readonly link?: { readonly href: string; readonly text: string };
  /** A button that posts to `action` on this server, as the main button. */
  readonly form?: { readonly action: string; readonly label: string };
  /** The report to go back to. */
  readonly back?: string;
  /** Reload after this many seconds (without script, for the upload's page). */
  readonly refresh?: number;
  /** The upload's page: it follows the share `state` of the run `run` live, at `routes`. */
  readonly follow?: {
    readonly state: string;
    readonly run: string;
    readonly routes: { readonly status: string; readonly source: string; readonly encoded: string };
  };
}

/** A page of the Share button's routes (see the top of this file). */
export const renderSharePage = (page: SharePage): string => {
  const again = page.code === undefined ? page.refresh : page.wait;
  return `<!doctype html>\n${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      ${
        again === undefined
          ? ''
          : html`<noscript><meta http-equiv="refresh" content="${String(again)}" /></noscript>`
      }
      <title>${`${page.title} · screw-bugs`}</title>
      ${favicon} ${webFonts}
      <style>
        ${new Markup(styles + sharePageStyles)}
      </style>
    </head>
    <body
      ${page.code === undefined ? '' : new Markup('data-phase="pairing"')}
      ${
        page.follow === undefined
          ? ''
          : html`data-phase="following" data-state="${page.follow.state}"
            data-run="${page.follow.run}" data-status="${page.follow.routes.status}"
            data-source="${page.follow.routes.source}" data-encoded="${page.follow.routes.encoded}"`
      }
      ${
        page.code === undefined || page.wait === undefined
          ? ''
          : new Markup(`data-wait="${page.wait}"`)
      }
      ${
        page.code === undefined && page.follow === undefined && page.refresh !== undefined
          ? new Markup(`data-refresh="${page.refresh}"`)
          : ''
      }
    >
      ${menuBar({ ends: html`${githubLink(640)}${themeButton(true)}` })}
      <main>
        <section
          class="${['card', page.failed ? 'failed' : '', page.follow ? 'follow' : ''].filter(Boolean).join(' ')}"
          aria-labelledby="title"
        >
          <h1 id="title">${page.title}</h1>
          <p id="text" aria-live="polite">${page.text}</p>
          ${
            page.follow === undefined
              ? ''
              : html`<progress id="bar" aria-label="Upload progress"></progress>
                  <figure>
                    <img id="shot" alt="The screenshot going up now" hidden />
                    <figcaption id="name"></figcaption>
                  </figure>`
          }
          ${
            page.code === undefined
              ? ''
              : html`<div class="code">
                  <output aria-label="Pairing code">${page.code}</output>
                  <button
                    id="copy"
                    type="button"
                    class="pill quiet"
                    data-code="${page.code}"
                    hidden
                  >
                    <span class="i-copy">${icon('copy', { size: 16 })}</span
                    ><span class="i-check">${icon('check', { size: 16 })}</span
                    ><span class="copy-label">Copy</span>
                  </button>
                </div>`
          }
          ${
            page.link === undefined && page.form === undefined && page.back === undefined
              ? ''
              : html`<div class="acts">
                  ${
                    page.form === undefined
                      ? ''
                      : html`<form method="post" action="${page.form.action}">
                          <button type="submit" class="pill primary">${page.form.label}</button>
                        </form>`
                  }
                  ${
                    page.link === undefined
                      ? ''
                      : html`<a
                          ${page.code === undefined ? '' : new Markup('id="open"')}
                          class="pill primary"
                          href="${page.link.href}"
                          target="_blank"
                          rel="noopener noreferrer"
                          >${page.link.text}${icon('external-link', { size: 16 })}</a
                        >`
                  }
                  ${
                    page.back === undefined
                      ? ''
                      : html`<a class="pill quiet" href="${page.back}">Back to the report</a>`
                  }
                </div>`
          }
        </section>
      </main>
      ${new Markup(`<script>${SHARE_PAGE_SCRIPT}</script>`)}
    </body>
  </html>`}`;
};
