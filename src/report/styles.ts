import { CROP_WIDE } from './view.js';

/*
 * The report's styles. Colors are tokens with a light and a dark set: the system's choice by
 * default (`prefers-color-scheme`), or the reader's from the theme switch (`data-theme` on the
 * root, set by the page's script). Marks drawn over screenshots keep one color in both themes,
 * since screenshots have none, with a light and a dark halo so they read on any page.
 */

const light = `
  --bg: #f6f5f1; --paper: #fffefb; --ink: #1c1b18; --ink-2: #4f4c45; --ink-3: #75716a;
  --rule: #e4e1d8; --rule-2: #d3cfc3; --accent: #2b4bdb;
  --passed: #18703f; --passed-bg: #e3f2e8;
  --failed: #b42d26; --failed-bg: #fbe7e4;
  --blocked: #8a5100; --blocked-bg: #fbefd9;
  --not_verified: #5f5e5a; --not_verified-bg: #ebeae5;
  --agent: #5b3fc4; --agent-bg: #f3f0fd; --agent-rule: #cdc2f5;
  --code: #1f5fae; --code-bg: #e8f0fb;
  --legend-red: #c42b2b; --legend-green: #13784a;
  --marker: #e4f86a; --marker-ink: #1c1b18; --marker-hover: #d4ec3c;
  --player: #121212;
  color-scheme: light;
`;

const dark = `
  --bg: #121210; --paper: #1b1b18; --ink: #edece7; --ink-2: #c3c0b7; --ink-3: #9a978e;
  --rule: #2d2c28; --rule-2: #3d3c36; --accent: #9db1ff;
  --passed: #6fd897; --passed-bg: #15291c;
  --failed: #ff8a7e; --failed-bg: #351a17;
  --blocked: #f4bd5c; --blocked-bg: #31260f;
  --not_verified: #b3b1a9; --not_verified-bg: #272723;
  --agent: #c3b5ff; --agent-bg: #211c35; --agent-rule: #4a3f7a;
  --code: #8cbcff; --code-bg: #15233a;
  --legend-red: #ff8a84; --legend-green: #6fd897;
  --marker: #d9ec5a; --marker-ink: #121210; --marker-hover: #e8f77f;
  --player: #000;
  color-scheme: dark;
`;

export const styles = /* css */ `
:root { ${light}
  --mark-red: #e5484d; --mark-green: #12a150; --mark-step: #2f6fd6;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } }
:root[data-theme="dark"] { ${dark} }
* { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; color: var(--ink); font: 16px/1.6 var(--sans); -webkit-font-smoothing: antialiased; font-variant-numeric: tabular-nums; }
.page { max-width: 980px; margin: 0 auto; padding: 28px 28px 64px; }
a { color: var(--accent); text-underline-offset: 2px; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
code { font: 0.86em var(--mono); }
q.value { quotes: "\\201C" "\\201D"; font-weight: 600; }
.note { color: var(--ink-3); }
.label { margin: 0 0 12px; font: 600 11.5px/1.4 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
h1, h2, h3, h4 { text-wrap: balance; }

.by { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px 1px 6px; border-radius: 4px; font: 600 11px/1.6 var(--sans); letter-spacing: 0.04em; text-transform: uppercase; white-space: nowrap; vertical-align: middle; }
.by .icon { width: 13px; height: 13px; }
.by-agent { color: var(--agent); background: var(--agent-bg); border: 1px dashed var(--agent-rule); }
.by-code { color: var(--code); background: var(--code-bg); border: 1px solid color-mix(in srgb, var(--code) 30%, transparent); }
.agent { border-left: 3px dashed var(--agent-rule); padding-left: 18px; }

.masthead { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding-bottom: 14px; border-bottom: 1px solid var(--ink); }
.brand { font-weight: 700; letter-spacing: -0.01em; }
.brand-sub { font-weight: 400; color: var(--ink-3); margin-left: 6px; }
.job { flex: 1; }
.walkthrough-link { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; font-size: 14px; }
.walkthrough-link .icon { width: 13px; height: 13px; }
.job code { color: var(--ink-2); }
.theme { display: inline-flex; border: 1px solid var(--rule-2); border-radius: 6px; overflow: hidden; }
.theme[hidden] { display: none; }
.theme button { font: 500 12.5px/1 var(--sans); color: var(--ink-2); background: var(--paper); border: 0; padding: 6px 10px; cursor: pointer; }
.theme button + button { border-left: 1px solid var(--rule-2); }
.theme button[aria-pressed="true"] { background: var(--ink); color: var(--bg); }

.intro { padding: 44px 0 8px; }
.kicker { margin: 0 0 18px; color: var(--ink-3); font-size: 14.5px; }
.headline-block { margin: 0; }
.headline-block .by { margin-bottom: 10px; }
.headline { margin: 0; font: 600 clamp(25px, 1.6vw + 18px, 36px)/1.18 var(--sans); letter-spacing: -0.015em; max-width: 46ch; overflow-wrap: anywhere; }
.standfirst { margin: 18px 0 0; font: 400 18px/1.55 var(--sans); color: var(--ink-2); max-width: 44em; overflow-wrap: anywhere; }
.derived { margin: 6px 0 0; font-size: 12.5px; color: var(--ink-3); font-style: italic; }
.asked { margin: 22px 0 0; padding: 2px 0 2px 18px; border-left: 2px solid var(--rule-2); }
.asked .label { margin-bottom: 4px; }
.asked-text { margin: 0; color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.verdict { margin: 30px 0 0; font-weight: 600; font-size: 15px; color: var(--ink-2); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.verdict.good { color: var(--passed); }
.verdict.bad { color: var(--failed); }
.verdict.partial { color: var(--blocked); }
.not-tested { margin: 16px 0 0; padding: 12px 16px 12px 18px; background: var(--blocked-bg); border: 1px dashed var(--blocked); border-left: 3px dashed var(--blocked); border-radius: 4px; }
.not-tested h2 { margin: 0 0 6px; font: 600 15.5px/1.3 var(--sans); color: var(--blocked); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.not-tested ul { margin: 0; padding-left: 20px; }
.not-tested li { margin-bottom: 3px; overflow-wrap: anywhere; }
.not-tested .why { color: var(--ink-2); }

.alert { margin: 20px 0 0; padding: 12px 16px; border: 1px solid var(--failed); border-left-width: 4px; background: var(--failed-bg); border-radius: 4px; overflow-wrap: anywhere; }

.results { margin-top: 26px; }
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.tile { padding: 14px 16px 12px; background: var(--paper); border: 1px solid var(--rule); border-top: 3px solid var(--c); border-radius: 4px; }
.tile.zero { border-top-color: var(--rule-2); }
.tile.zero .tile-count { color: var(--ink-3); }
.tile-count { display: block; font: 500 32px/1 var(--sans); letter-spacing: -0.01em; }
.tile-label { display: flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 13px; color: var(--ink-2); }
.tile .icon { color: var(--c); }
.tile.zero .icon { color: var(--ink-3); }
.bar { display: flex; gap: 2px; height: 6px; margin: 14px 0 0; border-radius: 3px; overflow: hidden; }
.seg { background: var(--c); min-width: 6px; }
.seg.s-not_verified { background: repeating-linear-gradient(135deg, var(--c) 0 2px, transparent 2px 5px); }
.index { list-style: none; margin: 18px 0 0; padding: 0; border-top: 1px solid var(--rule); }
.index li { border-bottom: 1px solid var(--rule); }
.index a { display: flex; align-items: center; gap: 12px; padding: 10px 2px; color: inherit; text-decoration: none; }
.index a:hover .index-title { text-decoration: underline; text-underline-offset: 3px; }
.index-title { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }

.s-passed { --c: var(--passed); --c-bg: var(--passed-bg); }
.s-failed { --c: var(--failed); --c-bg: var(--failed-bg); }
.s-blocked { --c: var(--blocked); --c-bg: var(--blocked-bg); }
.s-not_verified { --c: var(--not_verified); --c-bg: var(--not_verified-bg); }

.icon { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px 2px 6px; border-radius: 999px; font-size: 12.5px; font-weight: 600; white-space: nowrap; color: var(--c); background: var(--c-bg); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); }
.badge .icon { width: 14px; height: 14px; }
.s-not_verified.badge { border-style: dashed; }
.case-n { font: 500 12px var(--mono); color: var(--ink-3); }

.band { margin: 48px 0 0; padding: 28px 28px 30px; border-radius: 8px; }
.agent-band { background: var(--agent-bg); border: 1px dashed var(--agent-rule); }
.band-head { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-bottom: 8px; }
.band-head h2 { margin: 0; font: 600 30px/1.1 var(--sans); letter-spacing: -0.015em; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--ink-2); font-size: 14.5px; margin: 0 0 6px; }
.lg-red, .lg-green, .lg-step { display: inline-flex; align-items: baseline; gap: 7px; }
.key { display: inline-grid; place-items: center; min-width: 20px; height: 18px; padding: 0 4px; border: 3px solid; border-radius: 3px; font: 700 11px/1 var(--sans); color: #fff; align-self: center; }
.lg-red .key { border-color: var(--mark-red); background: var(--mark-red); }
.lg-green .key { border-color: var(--mark-green); background: var(--mark-green); }
.lg-step .key { border: 2px dashed var(--mark-step); background: transparent; }
.legend .key { min-width: 22px; height: 14px; background: transparent; }
.lg-red strong { color: var(--legend-red); }
.lg-green strong { color: var(--legend-green); }
.fixes { list-style: none; margin: 0; padding: 0; }
.fix { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 20px; padding: 26px 0 0; margin-top: 22px; border-top: 1px solid var(--agent-rule); }
.rank { display: block; font: 600 48px/0.9 var(--sans); color: var(--ink); }
.sev { display: block; margin-top: 8px; font-weight: 700; font-size: 14px; }
.sev-high { color: var(--failed); }
.sev-medium { color: var(--blocked); }
.sev-low { color: var(--ink-3); }
.fix h3 { margin: 0 0 6px; font: 600 22px/1.25 var(--sans); letter-spacing: -0.01em; overflow-wrap: anywhere; }
.fix p { margin: 0 0 10px; overflow-wrap: anywhere; }
.fix-cases { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.crop { margin: 14px 0 0; }
.crop .frame { position: relative; display: grid; overflow: hidden; border-radius: 4px; box-shadow: 0 0 0 1px var(--rule-2); background: var(--paper); }
.crop figcaption { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; font-size: 13.5px; color: var(--ink-2); }

.details { margin-top: 48px; }
.meta { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; border-top: 1px solid var(--rule); border-left: 1px solid var(--rule); }
.meta div { padding: 12px 14px; border-right: 1px solid var(--rule); border-bottom: 1px solid var(--rule); min-width: 0; }
.meta dt { font: 600 11px/1.4 var(--sans); letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-3); }
.meta dd { margin: 3px 0 0; overflow-wrap: anywhere; }
.meta div:first-child { grid-column: span 3; }
.meta div:nth-child(7) { grid-column: span 3; }
.video-line { display: block; }
.warn { color: var(--failed); font-weight: 600; }
.session-note { margin: 12px 0 0; color: var(--ink-2); font-size: 14.5px; }
.state { text-transform: capitalize; }
.state-errored { color: var(--failed); font-weight: 600; }
.state-finished { font-weight: 600; }

.cases { margin-top: 48px; }
.case { position: relative; margin: 0 0 20px; padding: 24px 26px 26px; background: var(--paper); border: 1px solid var(--rule); border-radius: 6px; }
.case::before { content: ""; position: absolute; left: -1px; top: -1px; bottom: -1px; width: 4px; border-radius: 6px 0 0 6px; background: var(--c); }
.case.s-not_verified::before { background: repeating-linear-gradient(180deg, var(--c) 0 6px, transparent 6px 10px); }
.case-head { display: flex; align-items: baseline; gap: 12px; }
.case-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 21px/1.3 var(--sans); letter-spacing: -0.01em; overflow-wrap: anywhere; }
.case-head .badge { align-self: center; }
.case-id { margin: 4px 0 0 32px; font-size: 12.5px; color: var(--ink-3); }
.success, .continued { margin: 14px 0 0; color: var(--ink-2); overflow-wrap: anywhere; }
.success .label, .continued .label { display: inline; margin: 0 6px 0 0; }
.reason { margin: 14px 0 0; padding: 12px 14px; background: var(--c-bg); border-radius: 4px; overflow-wrap: anywhere; white-space: pre-wrap; }
.case > .label { margin-top: 24px; }

.player { margin: 18px 0 0; }
.player video { display: block; width: 100%; max-height: 560px; aspect-ratio: auto 16 / 10; background: var(--player); border-radius: 6px; }
.device-mobile .player video { aspect-ratio: auto 9 / 19.5; }
/* Players load nothing until played: a clear button says so, and where the case starts. */
.screen { position: relative; }
.play { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); display: inline-flex; align-items: center; gap: 8px; padding: 10px 18px 10px 14px; border-radius: 999px; background: rgba(0,0,0,.72); color: #fff; font: 600 15px/1.2 var(--sans); text-decoration: none; white-space: nowrap; box-shadow: 0 0 0 1px rgba(255,255,255,.35); }
.play:hover { background: rgba(0,0,0,.86); }
.play .icon { width: 18px; height: 18px; fill: currentColor; }
.play strong { font-weight: 700; }
.started .play { display: none; }
.filebar { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 16px; padding-top: 8px; font-size: 13.5px; color: var(--ink-2); }
.file { font: 12px var(--mono); color: var(--ink-3); overflow-wrap: anywhere; }
.file a, a.file { color: inherit; }
.video-problem { margin: 12px 0 0; padding: 10px 14px; border: 1px solid var(--blocked); border-left-width: 4px; background: var(--blocked-bg); border-radius: 4px; }

.tc { display: inline-block; font: 600 0.92em/1.3 var(--sans); color: var(--marker-ink); background: var(--marker); border-radius: 2px; padding: 1px 6px 1px 5px; text-decoration: none; white-space: nowrap; }
.tc::before { content: ""; display: inline-block; border-left: 6px solid currentColor; border-top: 4px solid transparent; border-bottom: 4px solid transparent; margin-right: 5px; vertical-align: 1px; }
a.tc:hover { background: var(--marker-hover); }
.tc.off { background: transparent; color: var(--ink-3); padding: 0; }
.tc.off::before { display: none; }

.writeup { margin: 22px 0 0; }
.agent-head { margin: 0 0 10px; }
.outcome { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 28px; }
.outcome .did { grid-column: 1 / -1; }
.writeup h4 { margin: 10px 0 6px; font: 600 15.5px/1.3 var(--sans); }
.writeup h4.ok { color: var(--passed); }
.writeup h4.bad { color: var(--failed); }
.writeup ul { margin: 0; padding-left: 20px; }
.writeup li { margin-bottom: 4px; overflow-wrap: anywhere; }
.writeup .note { margin: 0; }
.moments { list-style: none; margin: 0; padding: 0; }
.moments li { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 10px; align-items: baseline; padding: 4px 0; border-bottom: 1px solid var(--rule); overflow-wrap: anywhere; }
.moments .tc { justify-self: start; }
.observed { margin-top: 12px; padding: 8px 12px 10px; border: 1px dashed var(--blocked); border-radius: 4px; background: var(--blocked-bg); }
.observed h4 { margin-top: 0; color: var(--blocked); }

.shot { margin: 0; position: relative; }
.shot .frame { position: relative; display: grid; border-radius: 4px; overflow: hidden; background: var(--bg); box-shadow: 0 0 0 1px var(--rule-2); }
/* Frames size what is drawn over them (container units); figures pick their wide or narrow crop. */
.frame { container-type: inline-size; }
.shot, .crop { container: fig / inline-size; }
.shot img { display: block; width: 100%; height: auto; }
.frame.zoom img { position: absolute; max-width: none; height: auto; }
/* What a frame says when its image cannot load: under the image, so it shows only then. At the
   top, clear of the boxes a zoomed frame has in its middle; the script centers it and hides them. */
.frame { text-decoration: none; }
.frame > img, .frame > .unloaded { grid-area: 1 / 1; }
.frame > img { color: transparent; }
.frame > .unloaded { align-self: start; justify-self: center; max-width: 34em; padding: 12px 16px; font-size: 13px; line-height: 1.45; text-align: center; color: var(--ink-2); overflow-wrap: anywhere; }
.unloaded code { font: 12px var(--mono); }
.broken .frame { background: var(--paper); box-shadow: inset 0 0 0 1px var(--rule-2); }
.broken .frame > img, .broken .mk, .broken .mk-switch { display: none; }
.broken .frame > .unloaded { align-self: center; color: var(--ink); }
.player .unloaded { margin: 0; padding: 28px 20px; border: 1px dashed var(--rule-2); border-radius: 6px; background: var(--paper); text-align: center; overflow-wrap: anywhere; }
.player.broken .screen { display: none; }
.zoomed { font-family: var(--sans); }
.shot figcaption { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin-top: 7px; font-size: 13px; color: var(--ink-2); }
.cap { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
.shot-id { font: 12px var(--mono); color: var(--ink-3); }
.shot.prominent { margin-top: 18px; }
.shot.prominent .frame { box-shadow: 0 0 0 1px var(--c), 0 0 0 4px var(--c-bg); }
.shot.missing figcaption { color: var(--ink-3); }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 18px; }
.shots .shot.marked { grid-column: 1 / -1; }

/* Marks go over their element and draw outside it: a line \`--gap\` away from its edges, with a
   white ring on either side and a dark one outside, so they read on any page and never cover what
   they mark. Lines and labels shrink with the frame (container units), down to a readable least;
   the report's code works out the same sizes to place labels (see \`reach\`, \`labelSize\`). Only on
   an edge of the image (\`.fl-*\`), with no room outside, does the line go inside. */
.mk { --bw: clamp(1.5px, 0.4cqi, 3px); --gap: clamp(1px, 0.25cqi, 2px); --in: calc(-1 * (var(--gap) + var(--bw))); --t: var(--in); --r: var(--in); --b: var(--in); --l: var(--in); --out: calc(var(--gap) + var(--bw) + 2px); --ot: var(--out); --or: var(--out); --ob: var(--out); --ol: var(--out); position: absolute; pointer-events: none; }
.mk::before { content: ""; position: absolute; inset: var(--t) var(--r) var(--b) var(--l); border: var(--bw) solid var(--mk-c); border-radius: 3px; box-shadow: 0 0 0 1px rgba(255,255,255,.95), 0 0 0 2px rgba(0,0,0,.35), inset 0 0 0 1px rgba(255,255,255,.95); }
.mk.fl-t { --t: 0px; } .mk.fl-r { --r: 0px; } .mk.fl-b { --b: 0px; } .mk.fl-l { --l: 0px; }
.mk:is(.fl-t, .cut-t) { --ot: 0px; } .mk:is(.fl-r, .cut-r) { --or: 0px; }
.mk:is(.fl-b, .cut-b) { --ob: 0px; } .mk:is(.fl-l, .cut-l) { --ol: 0px; }
.mk-red { --mk-c: var(--mark-red); }
.mk-green { --mk-c: var(--mark-green); }
.mk-step { --mk-c: var(--mark-step); --bw: clamp(1px, 0.3cqi, 2px); }
.mk-step::before { border-style: dashed; }
.mk-n { position: absolute; padding: 1px 0.5em; border-radius: 3px; font: 700 clamp(10px, 2cqi, 12px)/1.4 var(--sans); color: #fff; white-space: nowrap; background: var(--mk-c); box-shadow: 0 0 0 1.5px rgba(255,255,255,.95); }
.mk-step .mk-n { font-weight: 600; }
/* Labels sit outside their box, on the side code picked (see placeLabels), never over the element. */
.at-above-start, .at-above-end { bottom: calc(100% + var(--ot) + 4px); }
.at-below-start, .at-below-end { top: calc(100% + var(--ob) + 4px); }
.at-above-start, .at-below-start { left: calc(-1 * var(--ol)); }
.at-above-end, .at-below-end { right: calc(-1 * var(--or)); }
.at-right { left: calc(100% + var(--or) + 4px); top: calc(-1 * var(--ot)); }
.at-left { right: calc(100% + var(--ol) + 4px); top: calc(-1 * var(--ot)); }
.at-inside { left: 0; top: 0; }
.mk-toggle { position: absolute; opacity: 0; pointer-events: none; }
.mk-toggle:not(:checked) ~ .frame .mk { display: none; }
.mk-switch { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--ink-2); border: 1px solid var(--rule-2); border-radius: 999px; padding: 0 9px 0 7px; background: var(--paper); }
.mk-switch::before { content: "\\2713  "; color: var(--passed); }
.mk-toggle:not(:checked) ~ figcaption .mk-switch::before { content: "\\2715  "; color: var(--ink-3); }
.mk-toggle:focus-visible ~ figcaption .mk-switch { outline: 3px solid var(--accent); outline-offset: 2px; }
.mk-legend { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 4px; font-size: 13.5px; }
.mk-legend li { display: flex; gap: 8px; align-items: baseline; overflow-wrap: anywhere; }
.mk-legend .unplaced .key { opacity: .45; }
@container fig (width < ${CROP_WIDE.frame}px) { :is(.shot, .crop) .v-wide { display: none; } }
@container fig (width >= ${CROP_WIDE.frame}px) { :is(.shot, .crop) .v-narrow { display: none; } }

.steps { list-style: none; margin: 0; padding: 0; border: 1px solid var(--rule); border-radius: 4px; overflow: hidden; }
.step { display: grid; grid-template-columns: 26px 18px minmax(0, 1fr) auto auto; align-items: baseline; gap: 10px; padding: 8px 12px; border-top: 1px solid var(--rule); }
.step:first-child { border-top: 0; }
.step-n { font: 500 12px var(--mono); color: var(--ink-3); text-align: right; }
.step-mark { align-self: start; display: flex; padding-top: 4px; color: var(--passed); }
.step-mark .icon { width: 14px; height: 14px; }
.step-text { overflow-wrap: anywhere; }
.step-text code { padding: 1px 5px; border-radius: 3px; background: var(--bg); }
.step-files { display: block; margin-top: 4px; font-size: 13px; color: var(--ink-2); }
.step-file { display: block; }
.step-time .tc { font-size: 12.5px; }
.step-state { font-size: 12px; color: var(--ink-3); white-space: nowrap; }
.step.st-not-run .step-text, .step.st-not-run .step-n, .step.st-not-run .step-mark { color: var(--ink-3); }
.step.st-decided { background: var(--c-bg); box-shadow: inset 3px 0 0 var(--c); }
.step.st-decided .step-mark, .step.st-decided .step-state { color: var(--c); font-weight: 600; }
.steps-toggle { margin-top: 22px; }
.steps-toggle summary { cursor: pointer; color: var(--ink-2); font-size: 13.5px; margin-bottom: 10px; }

.next { margin: 6px 0 0; padding-left: 22px; }
.next li { margin: 6px 0; overflow-wrap: anywhere; }

.foot { margin-top: 48px; padding-top: 14px; border-top: 1px solid var(--rule); font-size: 13px; color: var(--ink-3); }
.foot strong { color: var(--ink-2); }

@media (max-width: 680px) {
  .page { padding: 18px 16px 48px; }
  .meta { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .meta div:first-child, .meta div:nth-child(7) { grid-column: span 2; }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .case { padding: 18px 16px 20px; }
  .case-id { margin-left: 0; }
  .band { padding: 20px 16px; }
  .fix { grid-template-columns: 1fr; gap: 6px; }
  .rank { display: inline; font-size: 30px; margin-right: 10px; }
  .sev { display: inline; }
  .outcome { grid-template-columns: 1fr; }
  .step { grid-template-columns: 22px 16px minmax(0, 1fr); }
  .step-time, .step-state { grid-column: 3; }
}
@media print {
  html { background: #fff; }
  .theme, .mk-switch { display: none; }
  .case, .fix { break-inside: avoid; }
  .steps-toggle:not([open]) > *:not(summary) { display: block; }
}
@media (prefers-reduced-motion: reduce) { * { scroll-behavior: auto !important; } }
`;
