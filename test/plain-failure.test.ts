import { describe, expect, it } from '@effect/vitest';
import { plainFailure, reasonHeads } from '../src/core/index.js';
import type { Step } from '../src/schema/index.js';

const JOB = 'http://localhost:5273/';

/** The reason the run gives (`headed`), and what a person reads instead. */
const plain = (steps: ReadonlyArray<Step>, message: string, pageUrl?: string) => {
  const at = steps.length - 1;
  const reason = `${reasonHeads(steps, at)[0]}: ${message}`;
  return plainFailure({ steps, at, reason, jobUrl: JOB, pageUrl });
};

const open: Step = { action: 'goto', url: JOB };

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

  it('names a css element by its label and tag, never by its selector', () => {
    const css =
      '[data-dock-root] button[aria-label="docktest/dock-demo"][aria-current="page"][data-filled-active]';
    expect(
      plain(
        [open, { action: 'waitFor', target: { css }, timeoutMs: 10_000 }],
        `No element matching css "${css}" became visible within 10 s.`,
      ),
    ).toBe('The "docktest/dock-demo" button never showed up (waited 10 s).');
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
        'No visible element matched css "input[placeholder=\\"Email\\"]" within 5 s.',
      ),
    ).toBe('Couldn\'t find the "Email" field to fill in (waited 5 s).');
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

  it('says where a link goes', () => {
    expect(
      plain(
        [
          open,
          {
            action: 'expectLink',
            target: { role: 'link', name: 'Docs' },
            href: '/docs',
            match: 'exact',
          },
        ],
        'The link goes to http://localhost:5273/help, not /docs.',
      ),
    ).toBe('The "Docs" link goes to /help, not /docs.');
  });

  it('gives nothing without the step that decided the case', () => {
    expect(plainFailure({ steps: [open], at: 3, reason: 'x', jobUrl: JOB })).toBeUndefined();
  });
});
