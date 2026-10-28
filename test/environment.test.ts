import { describe, expect, it } from '@effect/vitest';
import { analyticsEnabled, isNonInteractive } from '../src/cli/environment.js';

describe('environment', () => {
  it('is non-interactive in CI or without a TTY', () => {
    expect(isNonInteractive({ CI: 'true' }, true)).toBe(true);
    expect(isNonInteractive({}, false)).toBe(true);
    expect(isNonInteractive({}, true)).toBe(false);
  });

  it('keeps analytics off unless opted in, and DO_NOT_TRACK wins', () => {
    expect(analyticsEnabled({})).toBe(false);
    expect(analyticsEnabled({ SCREW_BUGS_ANALYTICS: '1' })).toBe(true);
    expect(analyticsEnabled({ SCREW_BUGS_ANALYTICS: '1', DO_NOT_TRACK: '1' })).toBe(false);
  });
});
