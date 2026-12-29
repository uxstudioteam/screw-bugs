import { Config, Effect, Layer } from 'effect';
import { type RenderOptions, reportRendererHtml } from '../report/index.js';

/*
 * The Feedback button of the reports this copy writes (`RenderOptions.feedback`): a link to the
 * project's GitHub issues, opened in a new tab (`'issues'`); the pages connect nowhere for it. Only
 * the pages Cloud hosts keep the in-page form that sends to Cloud. `SCREW_BUGS_FEEDBACK=0` (or
 * false, no, off) leaves the button out.
 */

/** `SCREW_BUGS_FEEDBACK=0` (or false, no, off) leaves the reports' Feedback button out. */
const feedbackEnabled = Config.String('SCREW_BUGS_FEEDBACK').pipe(
  Config.map((value) => !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())),
  Config.withDefault(true),
);

/** The local reports' feedback setting. */
export const localFeedback: Effect.Effect<RenderOptions['feedback']> = Effect.gen(function* () {
  return (yield* feedbackEnabled.pipe(Effect.orElseSucceed(() => true))) ? 'issues' : false;
});

/** The report module's renderer for the reports this copy writes: the local pages. */
export const ReportRendererLocal = Layer.unwrap(
  localFeedback.pipe(Effect.map((feedback) => reportRendererHtml({ feedback }))),
);
