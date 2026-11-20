import { describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Clock, Effect } from 'effect';
import { type CDPSession } from 'playwright-core';
import { found, useFixtureSite } from './browser-fixture.js';
import {
  expectPressedAt,
  first,
  GOT,
  launched,
  outcome,
  servedPage,
  sessionOn,
  unchanged,
} from './browser-input.js';

describe.skipIf(!found)('recording input in a real browser', () => {
  useFixtureSite();

  it.live(
    'says where and when it clicked, typed and scrolled: the point the page got the click at',
    () =>
      Effect.gen(function* () {
        // A button below the fold, and a field.
        const { session, read, viewport } = yield* sessionOn(
          `<div style="height: 1500px"></div><label>Name <input id="n"></label>` +
            `<button style="width: 120px; height: 40px; margin-left: 200px">Save</button>` +
            `<input type="file" id="f" hidden>${GOT}`,
        );
        const fill = yield* session.page.fill({ label: 'Name' }, 'Ada');
        const clickCalled = yield* Clock.currentTimeMillis;
        const click = yield* session.page.click({ role: 'button', name: 'Save' });
        const got = yield* read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expect(click.viewport).toEqual(viewport);
        // The point the page got its press at, scrolled into view by Playwright, in its button.
        const pressed = first(got, 'pointerdown');
        expectPressedAt(click.point, pressed);
        // In the middle of the button, scrolled into view; no box of its own.
        const box = yield* read<ReadonlyArray<number>>(
          `(() => { const r = document.querySelector('button').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`,
        );
        expect(click.point!.x).toBeCloseTo(box[0]! + box[2]! / 2, 0);
        expect(click.point!.y).toBeCloseTo(box[1]! + box[3]! / 2, 0);
        expect(click.target).toBeUndefined();
        expect(Math.abs(clickCalled + click.afterMs! - pressed.at)).toBeLessThan(50);
        // Typing, and files set on an input directly, reach the page as edits, which a page can
        // make trusted itself: nothing recorded.
        expect(fill).toEqual({});
        const upload = yield* session.page.upload({ css: '#f' }, [import.meta.filename]);
        expect(upload).toEqual({});
        const scrolled = yield* session.page.scroll({ _tag: 'end', to: 'top', frames: [] });
        expect(scrolled.point).toBeUndefined();
        expect(scrolled.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves the page nothing to see: no global, no binding, and its own listeners in their order',
    () =>
      Effect.gen(function* () {
        const page =
          `<button style="width: 120px; height: 40px">Go</button><script>window.order = [];` +
          `for (const name of ['a', 'b', 'c']) addEventListener('pointerdown', () => order.push(name), true);` +
          `document.querySelector('button').addEventListener('pointerdown', () => order.push('target'));` +
          `addEventListener('pointerdown', () => order.push('bubble'));</script>`;
        const look = `[Object.getOwnPropertyNames(window).sort().join(), typeof __screwBugsInput, typeof getEventListeners]`;
        const { got, on, plain } = yield* unchanged(page, (on) =>
          Effect.gen(function* () {
            const result = yield* outcome(on.session.page.click({ role: 'button', name: 'Go' }));
            return {
              ...result,
              order: yield* on.read<ReadonlyArray<string>>('order'),
              look: yield* on.read<ReadonlyArray<string>>(look),
            };
          }),
        );
        expect(got.length).toBeGreaterThan(0);
        const watched = yield* on.read<ReadonlyArray<string>>(look);
        expect(watched).toEqual(yield* plain.read<ReadonlyArray<string>>(look));
        expect(watched[1]).toBe('undefined');
        expect(watched[2]).toBe('undefined');
        expect(yield* on.read<ReadonlyArray<string>>('order')).toEqual([
          'a',
          'b',
          'c',
          'target',
          'bubble',
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click on a button that moved once an overlay went, and that its handler removed',
    () =>
      Effect.gen(function* () {
        // Enabled but covered; after 600 ms it moves and the overlay goes, and clicking removes it.
        const { trace, got } = yield* unchanged(
          `<button id="b" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px" ` +
            `onclick="this.remove()">Covered</button>` +
            `<div id="o" style="position: fixed; inset: 0; z-index: 1"></div>` +
            `<script>setTimeout(() => { b.style.left = '420px'; o.remove() }, 600)</script>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Covered' })),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.x).toBeCloseTo(480, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click whose handler scrolled the page',
    () =>
      Effect.gen(function* () {
        const { trace, got } = yield* unchanged(
          `<div style="height: 3000px"></div>` +
            `<button style="position: absolute; left: 100px; top: 400px; width: 120px; height: 40px" ` +
            `onclick="window.scrollTo(0, 200)">Scroll</button>`,
          (on) =>
            Effect.gen(function* () {
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Scroll' }),
              );
              expect(yield* on.read<number>('scrollY')).toBe(200);
              return result;
            }),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.y).toBeCloseTo(420, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'times a click from when the page got the press, not from a pointerover handler that held it before',
    () =>
      Effect.gen(function* () {
        const hold = `const t = Date.now(); while (Date.now() - t < 1500);`;
        const { trace, got, called } = yield* unchanged(
          `<button style="width: 120px; height: 40px" ` +
            `onpointerover="if (!window.held) { window.held = true; ${hold} }">Hover</button>`,
          (on) =>
            Effect.gen(function* () {
              const called = yield* Clock.currentTimeMillis;
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Hover' }),
              );
              return { ...result, called };
            }),
        );
        const pressed = first(got, 'pointerdown');
        // The press came after the hold.
        expect(pressed.at - called).toBeGreaterThanOrEqual(1_400);
        expect(Math.abs(called + trace.afterMs! - pressed.at)).toBeLessThan(50);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'never records a press Playwright stopped because something covered the button as it pressed',
    () =>
      Effect.gen(function* () {
        // The mouse coming over the button covers it at once; then it moves, uncovered.
        // Playwright's own check stops the press that lands on the cover before the page's
        // elements get it; the page's capture listeners on window, which run before that check,
        // still see it.
        const { trace, got, clicked } = yield* unchanged(
          `<button id="b" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px" ` +
            `onclick="window.clicked = [event.clientX, event.clientY]">Shy</button>` +
            `<script>b.addEventListener('pointerover', () => { if (window.covered) return; window.covered = true;` +
            `const o = document.createElement('div'); o.style.cssText = 'position: fixed; inset: 0; z-index: 1';` +
            `document.body.append(o); setTimeout(() => { b.style.left = '420px'; o.remove() }, 300) })</script>`,
          (on) =>
            Effect.gen(function* () {
              const result = yield* outcome(on.session.page.click({ role: 'button', name: 'Shy' }));
              const clicked = yield* on.read<ReadonlyArray<number> | undefined>('window.clicked');
              return { ...result, clicked };
            }),
        );
        expect(first(got, 'pointerdown')).toMatchObject({ x: 160, y: 120 });
        // Only a press the button got is recorded, where it got it.
        if (clicked === undefined) expect(trace).toEqual({});
        else expectPressedAt(trace.point, { x: clicked[0]!, y: clicked[1]! });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'recording where it clicks never scrolls: a button that goes away when scrolled to early is still clicked',
    () =>
      Effect.gen(function* () {
        // Below the fold and disabled for a while; scrolling to it while it is disabled removes
        // it. Playwright scrolls only once it is enabled, so clicking it works.
        const { trace, got } = yield* unchanged(
          `<div style="height: 1500px"></div><button id="b" disabled>Go</button>` +
            `<script>addEventListener('scroll', () => { if (b.disabled) b.remove() });` +
            `setTimeout(() => { b.disabled = false }, 600)</script>`,
          (on) =>
            outcome(on.session.page.click({ role: 'button', name: 'Go' }, { timeoutMs: 5_000 })),
        );
        expect(trace).toHaveProperty('afterMs');
        expectPressedAt(trace.point, first(got, 'pointerdown'));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click on a button that moved while disabled',
    () =>
      Effect.gen(function* () {
        const { trace, got } = yield* unchanged(
          `<button id="b" disabled style="position: absolute; left: 20px; top: 50px; width: 120px; height: 40px">Move</button>` +
            `<script>setTimeout(() => { b.style.left = '420px'; b.disabled = false }, 500)</script>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Move' })),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.x).toBeCloseTo(480, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'says a click, a fill or a key acted when the page got it, not once its slow handler was done',
    () =>
      Effect.gen(function* () {
        // Handlers that hold the page for 1.5 s.
        const hold = `const t = Date.now(); while (Date.now() - t < 1500);`;
        const { got, traces, called, enabledAt } = yield* unchanged(
          `<button style="width: 120px; height: 40px" disabled id="b" onclick="${hold}">Slow</button>` +
            `<label>Name <input id="n" oninput="${hold}"></label>` +
            `<script>setTimeout(() => { b.disabled = false; window.enabledAt = Date.now() }, 400);` +
            `addEventListener('keydown', () => { ${hold} })</script>`,
          (on) =>
            Effect.gen(function* () {
              const called = { click: yield* Clock.currentTimeMillis, fill: 0, press: 0 };
              const click = yield* on.session.page.click({ role: 'button', name: 'Slow' });
              called.fill = yield* Clock.currentTimeMillis;
              const fill = yield* on.session.page.fill({ label: 'Name' }, 'Ada');
              called.press = yield* Clock.currentTimeMillis;
              const press = yield* on.session.page.press('Enter');
              const enabledAt = yield* on.read<number>('enabledAt');
              return { error: undefined, traces: { click, fill, press }, called, enabledAt };
            }),
        );
        // Each took more than the handler's 1.5 s, but acted near its start.
        expect(
          Math.abs(called.click + traces.click.afterMs! - first(got, 'pointerdown').at),
        ).toBeLessThan(50);
        // A fill is not timed at all (its edit is no proof it was the fill's).
        expect(traces.fill).toEqual({});
        expect(first(got, 'beforeinput').at - called.fill).toBeGreaterThanOrEqual(0);
        expect(
          Math.abs(called.press + traces.press.afterMs! - first(got, 'keydown').at),
        ).toBeLessThan(50);
        // The click waited for the button to be enabled first: the page got it after that, by
        // the page's own clock (not by how long the click took, which how long the page took to
        // open before it eats into, on a busy machine).
        expect(first(got, 'pointerdown').at).toBeGreaterThanOrEqual(enabledAt);
        expectPressedAt(traces.click.point, first(got, 'pointerdown'));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records the point Playwright clicks for turned, half-shown and closing buttons, and sends the page only that click',
    () =>
      Effect.gen(function* () {
        const { traces, got, on } = yield* unchanged(
          `<button style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px; transform: rotate(30deg) scale(1.5)">Turned</button>` +
            `<button style="position: fixed; right: -60px; top: 300px; width: 120px; height: 40px">Half</button>` +
            `<button style="position: absolute; left: 400px; top: 200px; width: 120px; height: 40px" onclick="this.remove()">Close</button>`,
          (on) =>
            Effect.gen(function* () {
              const traces = [];
              for (const name of ['Turned', 'Half', 'Close'])
                traces.push(yield* on.session.page.click({ role: 'button', name }));
              return { error: undefined, traces };
            }),
        );
        // One press and release each, and no other press or click.
        const pressing = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
        expect(got.map((e) => e[0]).filter((type) => pressing.includes(type as string))).toEqual(
          Array.from({ length: 3 }, () => [
            'pointerdown',
            'mousedown',
            'pointerup',
            'mouseup',
            'click',
          ]).flat(),
        );
        const presses = got.filter((e) => e[0] === 'pointerdown');
        traces.forEach((trace, i) => {
          expectPressedAt(trace.point, {
            x: presses[i]![1] as number,
            y: presses[i]![2] as number,
          });
          expect(trace.point!.x).toBeLessThanOrEqual(on.viewport.width);
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records no time or point for a click inside a frame, rather than a wrong one',
    () =>
      Effect.gen(function* () {
        const { trace, on } = yield* unchanged(
          `<iframe style="width: 400px; height: 200px; margin: 50px" ` +
            `srcdoc="<button onclick='parent.clicked = true'>Inside</button>"></iframe>`,
          (on) =>
            outcome(
              on.session.page.click({ frame: { css: 'iframe' }, role: 'button', name: 'Inside' }),
            ),
        );
        expect(yield* on.read<boolean>('window.clicked')).toBe(true);
        expect(trace).toEqual({});
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records a click that navigates, and clicks on the page it went to',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Where each page got its press, kept across the load.
        const keep = `<script>addEventListener('pointerdown', (e) => { sessionStorage.got = (sessionStorage.got || '') + e.clientX + ',' + e.clientY + ';' }, true)</script>`;
        const next = servedPage(
          `<button style="margin: 200px; width: 120px; height: 40px">Next</button>${keep}`,
        );
        const runs = [];
        for (const observed of [true, false]) {
          const on = yield* sessionOn(
            `<a href="${next}" style="display: block; margin: 100px; width: 100px">Onward</a>${keep}`,
            observed,
            browser,
          );
          const onward = yield* outcome(on.session.page.click({ role: 'link', name: 'Onward' }));
          yield* Effect.tryPromise(() => on.pw.waitForURL(next));
          const again = yield* outcome(on.session.page.click({ role: 'button', name: 'Next' }));
          const got = (yield* on.read<string>('sessionStorage.got'))
            .split(';')
            .filter(Boolean)
            .map((p) => p.split(',').map(Number));
          runs.push({ onward, again, got });
        }
        const [watched, plain] = runs as [(typeof runs)[0], (typeof runs)[0]];
        expect(watched.got).toEqual(plain.got);
        expect(watched.onward.error ?? watched.again.error).toBeUndefined();
        expect(plain.onward.error ?? plain.again.error).toBeUndefined();
        expect(watched.got).toHaveLength(2);
        // The page it went to is watched too.
        expectPressedAt(watched.onward.trace.point, {
          x: watched.got[0]![0]!,
          y: watched.got[0]![1]!,
        });
        expectPressedAt(watched.again.trace.point, {
          x: watched.got[1]![0]!,
          y: watched.got[1]![1]!,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves dialogs a click opens to the run, as without recording',
    () =>
      Effect.gen(function* () {
        const { trace, on } = yield* unchanged(
          `<button onclick="window.answer = [alert('Hi'), confirm('Sure?')]">Ask</button>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Ask' })),
        );
        expect(trace.point).toBeDefined();
        expect(yield* on.read<ReadonlyArray<unknown>>('window.answer')).toEqual([undefined, false]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'reads nothing from the page while it dispatches input, so no transition the page set off and undid starts',
    () =>
      Effect.gen(function* () {
        // A width the page's own capture listener on the element sets and its bubble listener
        // undoes, in one task: unless something makes the browser bring its style up to date
        // between them, there is no transition, and no transition event.
        const grow = (node: string, type: string) =>
          `${node}.addEventListener('${type}', () => { b.style.width = '200px' }, true);` +
          `${node}.addEventListener('${type}', () => { b.style.width = '100px' });`;
        const { traces, got } = yield* unchanged(
          `<button id="b" style="width: 100px; height: 40px; transition: width 1s">Grow</button>` +
            `<script>${grow('b', 'pointerdown')}${grow('b', 'mousedown')}${grow('document.body', 'keydown')}</script>`,
          (on) =>
            Effect.gen(function* () {
              const click = yield* on.session.page.click({ role: 'button', name: 'Grow' });
              yield* Effect.tryPromise(() => on.pw.evaluate('document.activeElement.blur()'));
              const press = yield* on.session.page.press('a');
              // Long enough for a transition that started to be seen.
              yield* Effect.sleep('300 millis');
              return { error: undefined, traces: { click, press } };
            }),
        );
        expect(got.filter((e) => String(e[0]).startsWith('transition'))).toEqual([]);
        expectPressedAt(traces.click.point, first(got, 'pointerdown'));
        expect(traces.press.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'measures no visual viewport, which would start a transition the page set off and undid',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Right after each frame the page sets a width, and 4 ms later undoes it: no frame comes
        // between, so there is no transition unless something brings the style up to date then.
        const html =
          `<button id="b" style="width: 100px; height: 40px; transition: width 1s">Grow</button>` +
          `<script>window.runs = 0; window.started = 0; addEventListener('transitionrun', () => started++);` +
          `const until = Date.now() + 1500; const go = () => { if (Date.now() > until) return;` +
          ` requestAnimationFrame(() => setTimeout(() => { b.style.width = '200px'; runs++;` +
          ` setTimeout(() => { b.style.width = '100px'; go() }, 4) }, 0)) }; go()</script>`;
        // Each probe, called over and over from a CDP session of its own while the page runs.
        const probe = (call: (cdp: CDPSession, world: number) => Promise<unknown>) =>
          Effect.gen(function* () {
            const on = yield* sessionOn(html, false, browser);
            return yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              const { frameTree } = await cdp.send('Page.getFrameTree');
              const { executionContextId: world } = await cdp.send('Page.createIsolatedWorld', {
                frameId: frameTree.frame.id,
                worldName: 'probe',
              });
              const end = Date.now() + 1400;
              while (Date.now() < end) await call(cdp, world);
              await cdp.detach();
              await on.pw.waitForTimeout(300);
              return on.pw.evaluate<[number, number]>('[runs, started]');
            });
          });
        const read = (expression: string) => (cdp: CDPSession, world: number) =>
          cdp.send('Runtime.evaluate', { expression, contextId: world });
        const metrics = yield* probe((cdp) => cdp.send('Page.getLayoutMetrics'));
        const offsets = yield* probe(read('visualViewport.offsetLeft + visualViewport.width'));
        // What `observeInput` reads besides the event's own fields.
        const observer = yield* probe(read('screenX + screenY + visualViewport.scale'));
        for (const [runs] of [metrics, offsets, observer]) expect(runs).toBeGreaterThan(30);
        // Most rounds start a transition when measured; when only the observer's reads run,
        // hardly any (a frame that comes late on a busy machine can start one on its own).
        expect(metrics[1]).toBeGreaterThan(metrics[0] / 2);
        expect(offsets[1]).toBeGreaterThan(offsets[0] / 2);
        expect(observer[1]).toBeLessThan(observer[0] / 10);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
