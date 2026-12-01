import type { IconName } from './icons.js';
import type { Assets } from './assets.js';
import { html, icon, safeRelative } from './markup.js';
import { type CaseView, caseShots } from './view.js';

/*
 * The card that floats at the bottom right of both pages and leads to the other one: on the report,
 * "Watch the walkthrough"; on the walkthrough, "Check out the report". The run's first screenshot
 * of the page's view in a small window (a screenshot, never the video: a page loads one video at a
 * time, see docs/reference.md), a round button over it and the card's name. It enters a moment after the
 * page shows, and on a phone it slides away while the page scrolls down (\`FLOAT_JS\`). Fullscreen
 * leaves it out.
 */

export const floatStyles = /* css */ `
.float { position: fixed; right: 24px; bottom: 24px; z-index: 20; display: grid; justify-items: center; gap: 10px; width: 211px; padding: 12px; border: 1px solid var(--float-border); border-radius: 14px; background: var(--float-bg); box-shadow: var(--float-shadow); color: var(--ink); text-decoration: none; transition: transform .3s var(--ease-out), opacity .2s ease; }
.float.away { transform: translateY(calc(100% + 24px)); opacity: 0; pointer-events: none; }
/* Its entrance, a moment after the page shows: it rises into place from below as it fades in,
   settling with a strong ease-out, then its button springs in. Filled backwards only, so
   once in, sliding away and back is its transition's again. None where the reader prefers less
   motion (the shared styles turn animations off). */
.float { animation: float-in .7s var(--ease-out) .6s backwards; }
.float-btn { animation: float-pop .5s cubic-bezier(.34, 1.56, .64, 1) 1.05s backwards; }
@keyframes float-in { from { opacity: 0; transform: translateY(32px) scale(.94); } }
@keyframes float-pop { from { opacity: 0; transform: scale(.4); } }
.float-win { display: block; width: 100%; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--subtle); }
.float-bar { display: flex; align-items: center; gap: 3px; height: 12px; padding: 0 6px; }
.float-bar i { width: 4px; height: 4px; border-radius: 50%; background: #ff5f57; }
.float-bar i:nth-child(2) { background: #febc2e; }
.float-bar i:nth-child(3) { background: #28c840; }
.float-screen { position: relative; display: block; aspect-ratio: 187 / 117; background: var(--video); }
.float-screen img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.float-btn { position: absolute; left: 50%; top: 50%; display: grid; place-items: center; width: 64px; height: 64px; margin: -32px 0 0 -32px; border-radius: 50%; background: rgba(0, 0, 0, .62); color: #fff; box-shadow: 0 0 0 2px rgba(255, 255, 255, .85), 0 6px 24px rgba(0, 0, 0, .35); transition: background-color .15s ease; }
.float-btn svg { width: 26px; height: 26px; }
.float-btn.play svg { margin-left: 4px; }
.float:hover .float-btn { background: rgba(0, 0, 0, .78); }
/* Its name: medium at the small size; a page whose type has semibold sets \`--float-label\`. */
.float-label { font: var(--float-label, var(--t-small-strong)); }
.float-label .narrow { display: none; }
/* Fullscreen is the player alone. */
.fs:is(:fullscreen, .focus) .float { display: none !important; }
@media (max-width: 900px) {
  .float { right: 16px; bottom: 16px; gap: 6px; width: 124px; padding: 8px; border-radius: 12px; }
  .float-bar { height: 8px; padding: 0 4px; gap: 2px; }
  .float-bar i { width: 3px; height: 3px; }
  .float-btn { width: 32px; height: 32px; margin: -16px 0 0 -16px; }
  .float-btn svg { width: 14px; height: 14px; }
  .float-btn.play svg { margin-left: 2px; }
  .float-label .wide { display: none; }
  .float-label .narrow { display: inline; }
}
`;

/**
 * On a phone, the floating card slides away while the page scrolls down and comes back as it
 * scrolls up or reaches its end. Part of each page's script, after \`PLAYER_JS\` (\`d\`, \`r\`).
 */
export const FLOAT_JS = `const fl=d.querySelector('.float');
  if(fl){let y0=scrollY;addEventListener('scroll',()=>{const y=scrollY,end=innerHeight+y>=r.scrollHeight-4;if(!matchMedia('(max-width: 900px)').matches||end||y<y0-4)fl.classList.remove('away');else if(y>y0+4)fl.classList.add('away');if(Math.abs(y-y0)>4)y0=y},{passive:true})}`;

/** The run's first screenshot of the page's view (else its first), as a URL; none without one. */
export const firstShot = (views: ReadonlyArray<CaseView>, assets: Assets): string | undefined => {
  const shots = views.flatMap((view) => caseShots(view));
  const first = shots.find((s) => s.shot.shot?.fullPage !== true) ?? shots[0];
  const file = first === undefined ? undefined : safeRelative(first.shot.path);
  return file === undefined ? undefined : assets.url(file);
};

/** The floating card: a link to the other page, by its name (and its short name, on a phone). */
export const floatCard = (options: {
  readonly href: string;
  readonly label: string;
  readonly short: string;
  readonly icon: IconName;
  readonly image: string | undefined;
}) =>
  html`<a class="float" href="${options.href}" aria-label="${options.label}">
    <span class="float-win" aria-hidden="true"
      ><span class="float-bar"><i></i><i></i><i></i></span
      ><span class="float-screen"
        >${options.image === undefined ? '' : html`<img src="${options.image}" alt="" loading="lazy" />`}<span
          class="${`float-btn ${options.icon}`}"
          >${icon(options.icon, { size: 26, filled: options.icon === 'play' })}</span
        ></span
      ></span
    ><span class="float-label" aria-hidden="true"
      ><span class="wide">${options.label}</span><span class="narrow">${options.short}</span></span
    >
  </a>`;
