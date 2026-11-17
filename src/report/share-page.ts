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
 * else a selected text area), and moves the page on: a page with `data-refresh` reloads after that
 * many seconds; the pairing code's page (`data-phase="pairing"`) asks for itself again every
 * `data-wait` seconds and reloads only once it is no longer the code (so a copy or a selection is
 * not lost every few seconds). Without the script, a meta refresh does both.
 */

/** Plain ES2020, without backslashes. */
export const SHARE_PAGE_SCRIPT = `(() => {
  const d = document, r = d.documentElement, K = 'screw-bugs-theme';
  let theme = 'system'; try { theme = localStorage.getItem(K) || theme; } catch (e) {} r.dataset.theme = theme;
  ${THEME_BUTTON_JS}
  const t = d.querySelector('.menubar .theme'); if (t) { themeCycle(t, K); t.hidden = false; }
  const c = d.getElementById('copy');
  if (c) {
    const label = c.querySelector('.copy-label'), was = label.textContent;
    let timer;
    c.hidden = false;
    c.addEventListener('click', async () => {
      const code = c.dataset.code;
      let ok = false;
      try { await navigator.clipboard.writeText(code); ok = true; } catch (e) {}
      if (!ok) {
        const a = d.createElement('textarea');
        a.value = code; a.setAttribute('readonly', ''); a.style.position = 'fixed'; a.style.opacity = '0';
        d.body.append(a); a.select();
        try { ok = d.execCommand('copy'); } catch (e) {}
        a.remove();
      }
      label.textContent = ok ? 'Copied' : 'Select the code to copy it';
      c.classList.toggle('copied', ok);
      clearTimeout(timer);
      timer = setTimeout(() => { label.textContent = was; c.classList.remove('copied'); }, 2000);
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
})();`;

/**
 * The pages' policy: their own styles and script, the fonts, nothing else; never in a frame. A
 * page with a form may post it to this server, then follow its redirect to `formTo` (Cloud).
 */
export const sharePageCsp = (formTo?: string) =>
  "default-src 'none'; img-src data:; font-src https://fonts.gstatic.com; " +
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
  /** Reload after this many seconds. */
  readonly refresh?: number;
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
        page.code === undefined || page.wait === undefined
          ? ''
          : new Markup(`data-wait="${page.wait}"`)
      }
      ${
        page.code === undefined && page.refresh !== undefined
          ? new Markup(`data-refresh="${page.refresh}"`)
          : ''
      }
    >
      ${menuBar({ ends: html`${githubLink(640)}${themeButton(true)}` })}
      <main>
        <section class="${page.failed ? 'card failed' : 'card'}" aria-labelledby="title">
          <h1 id="title">${page.title}</h1>
          <p>${page.text}</p>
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
