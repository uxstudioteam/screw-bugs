import { Effect } from 'effect';
import { NotImplemented } from '../core/index.js';
import type { ReportBundle } from '../schema/index.js';

/** Renders a short Markdown summary to paste into (or post on) a pull request. */
export const renderPrSummary = (_bundle: ReportBundle): Effect.Effect<string, NotImplemented> =>
  Effect.fail(new NotImplemented({ feature: 'The PR summary' }));
