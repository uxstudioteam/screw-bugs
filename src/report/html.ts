import { Effect } from 'effect';
import { NotImplemented } from '../core/index.js';
import type { ReportBundle } from '../schema/index.js';

/** Renders a self-contained HTML report for a finished run. */
export const renderHtmlReport = (_bundle: ReportBundle): Effect.Effect<string, NotImplemented> =>
  Effect.fail(new NotImplemented({ feature: 'The HTML report' }));
