import { describe, expect, it } from '@effect/vitest';
import { plainFailure, reasonHeads } from '../src/core/index.js';
import type { Step } from '../src/schema/index.js';

const JOB = 'http://localhost:5273/';

/** What a person reads for a case that stopped at the last step with `message` (see `headed`). */
const plain = (steps: ReadonlyArray<Step>, message: string) => {
  const at = steps.length - 1;
  const reason = `${reasonHeads(steps, at)[0]}: ${message}`;
  return plainFailure({ steps, at, reason, jobUrl: JOB });
};

const open: Step = { action: 'goto', url: JOB };
const dockCss =
  '[data-dock-root] button[aria-label="docktest/dock-demo"][aria-current="page"][data-filled-active]';

describe('plainFailure', () => {
  it('says where the page was for an address check, as a path on the job site', () => {
    expect(
      plain(
        [
          open,
          { action: 'click', target: { role: 'button', name: 'Create' } },
          { action: 'expectUrl', includes: '/dock-demo' },
        ],
        'The URL was http://localhost:5273/new, which does not contain "/dock-demo".',
      ),
    ).toBe('The address should include "/dock-demo", but the page was at /new.');
  });

  it('says nothing of its own for an address check that could not run', () => {
    expect(
      plain(
        [open, { action: 'expectUrl', includes: '/dashboard' }],
        'page.waitForURL: Target page, context or browser has been closed',
      ),
    ).toBeUndefined();
  });

  it('names a css element by its label and tag, never by its selector', () => {
    expect(
      plain(
        [open, { action: 'waitFor', target: { css: dockCss }, timeoutMs: 10_000 }],
        `No element matching css "${dockCss}" became visible within 10 s.`,
      ),
    ).toBe('The "docktest/dock-demo" button never showed up (waited 10 s).');
  });

  it('never names an element by what a selector rules out or only partly matches', () => {
    const named = (css: string) =>
      plain(
        [open, { action: 'waitFor', target: { css } }],
        `No element matching css "${css}" became visible within 5 s.`,
      );
    expect(named('button:not([aria-label="Cancel"])')).toBe(
      'The expected button never showed up (waited 5 s).',
    );
    expect(named('button[aria-label^="Save"]')).toBe(
      'The expected button never showed up (waited 5 s).',
    );
    expect(named('.foo\\+button')).toBe(
      'The element the test looked for never showed up (waited 5 s).',
    );
    expect(named('button[aria-label="Missing"], button[aria-label="Cancel"]')).toBe(
      'The element the test looked for never showed up (waited 5 s).',
    );
    expect(named('button/*[aria-label="Cancel"]*/[aria-label="Save"]')).toBe(
      'The element the test looked for never showed up (waited 5 s).',
    );
    expect(named('button:has-text("Save")')).toBe(
      'The "Save" button never showed up (waited 5 s).',
    );
  });

  it('reads css whitespace as a combinator and names nothing a hex escape spells', () => {
    const named = (css: string) =>
      plain(
        [open, { action: 'waitFor', target: { css } }],
        `No element matching css "${css}" became visible within 5 s.`,
      );
    expect(named('nav\tbutton[aria-label="Save"]')).toBe(
      'The "Save" button never showed up (waited 5 s).',
    );
    expect(named('button\nspan[title="Status"]')).toBe(
      'The "Status" element never showed up (waited 5 s).',
    );
    expect(named('button[aria-label="\\53 ave"]')).toBe(
      'The element the test looked for never showed up (waited 5 s).',
    );
    expect(named('.foo\\20 button')).toBe(
      'The element the test looked for never showed up (waited 5 s).',
    );
  });

  it('rewords only a message as the run ends it', () => {
    expect(
      plain(
        [open, { action: 'expectText', text: 'Saved' }],
        'The text did not appear within 5 s; check was interrupted.',
      ),
    ).toBeUndefined();
    expect(
      plain(
        [open, { action: 'expectText', text: 'Saved' }],
        'The text did not appear within 5 s; it is in an iframe: add "frame":{"css":"iframe"}.',
      ),
    ).toBe('The text "Saved" did not appear on the page (waited 5 s).');
    expect(
      plain(
        [open, { action: 'expectNoText', text: 'Error' }],
        '"Error" is on the page somewhere, the browser said.',
      ),
    ).toBeUndefined();
    expect(
      plain(
        [open, { action: 'waitFor', target: { css: '.x' }, state: 'hidden' }],
        'An element matching css ".x" was still visible after 5 s; and more.',
      ),
    ).toBeUndefined();
  });

  it('says an element is there but hidden', () => {
    expect(
      plain(
        [open, { action: 'waitFor', target: { css: '.never' } }],
        'No element matching css ".never" became visible within 5 s; 2 are in the page, but display: none on div.menu.',
      ),
    ).toBe('The element the test looked for is on the page but stayed hidden (waited 5 s).');
  });

  it('says what an action could not find', () => {
    expect(
      plain(
        [open, { action: 'click', target: { role: 'button', name: 'Save' }, timeoutMs: 8000 }],
        'No visible element matched button "Save" within 8 s.',
      ),
    ).toBe('Couldn\'t find the "Save" button to click (waited 8 s).');
    expect(
      plain(
        [open, { action: 'fill', target: { css: 'input[placeholder="Email"]' }, value: 'a@b.c' }],
        'No visible element matched css "input[placeholder="Email"]" within 5 s.',
      ),
    ).toBe('Couldn\'t find the "Email" field to fill in (waited 5 s).');
  });

  it('reads a reason withHint cut short', () => {
    const steps: ReadonlyArray<Step> = [open, { action: 'click', target: { text: 'Send' } }];
    expect(
      plainFailure({
        steps,
        at: 1,
        reason:
          'Clicking "Se…: Not found within 5 s; it is in an iframe: add "frame":{"css":"iframe"} to the target.',
        jobUrl: JOB,
      }),
    ).toBe('Couldn\'t find the text "Send" to click (waited 5 s).');
  });

  it('says what a page load did', () => {
    expect(plain([{ action: 'goto', url: '/dash' }], 'The page returned HTTP 500.')).toBe(
      'The page /dash answered with an error (HTTP 500).',
    );
    expect(
      plain(
        [open, { action: 'click', target: { text: 'Next' } }],
        'The page it opened returned HTTP 404, not the expected 200.',
      ),
    ).toBe(
      'After clicking "Next", the page it opened answered HTTP 404, but the test expected HTTP 200.',
    );
  });

  it('says a page went off the web, never that the action failed', () => {
    expect(
      plain(
        [open, { action: 'click', target: { role: 'link', name: 'Next' } }],
        'The page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
      ),
    ).toBe(
      'The page went to a data: address, which is not tested (only http and https pages are), so the case stopped at clicking the "Next" link.',
    );
  });

  it('says text that did or did not show', () => {
    expect(
      plain([open, { action: 'expectText', text: 'Saved' }], 'The text did not appear within 5 s.'),
    ).toBe('The text "Saved" did not appear on the page (waited 5 s).');
    expect(
      plain(
        [open, { action: 'expectNoText', text: 'Error' }],
        '"Error" is on the page (text "Error" in div.toast).',
      ),
    ).toBe('"Error" was shown on the page, but it should not be.');
  });

  it('says where a link goes, its expected address as the test gave it', () => {
    const link: Step = {
      action: 'expectLink',
      target: { role: 'link', name: 'Docs' },
      href: 'docs',
      match: 'exact',
    };
    expect(
      plain([open, link], 'The link goes to http://localhost:5273/account/help, not docs.'),
    ).toBe('The "Docs" link goes to /account/help, not to docs.');
  });

  it('never takes an element name for what happened', () => {
    const link: Step = {
      action: 'expectLink',
      target: { role: 'link', name: 'This is not a link' },
      href: '/x',
    };
    expect(
      plain([open, link], 'No visible element matched link "This is not a link" within 5 s.'),
    ).toBe('Couldn\'t find the "This is not a link" link (waited 5 s).');
  });

  it('gives nothing for a reason worded otherwise, or without the step', () => {
    expect(
      plain([open, { action: 'expectText', text: 'Saved' }], 'The text "Saved" did not appear.'),
    ).toBeUndefined();
    expect(plainFailure({ steps: [open], at: 3, reason: 'x', jobUrl: JOB })).toBeUndefined();
  });
});
