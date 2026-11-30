import { Config, Effect, Layer } from 'effect';
import { type RenderOptions, reportRendererHtml } from '../report/index.js';
import { cloudOrigin } from './share.js';

/*
 * Where the Feedback button of the reports this copy writes sends (`RenderOptions.feedback`): the
 * Cloud `SCREW_BUGS_CLOUD_URL` names (by default screw-bugs Cloud, as for sharing). The button is
 * left out, and the pages connect nowhere, with `SCREW_BUGS_FEEDBACK=0` (or false, no, off), or when
 * `SCREW_BUGS_CLOUD_URL` is not a Cloud origin screw-bugs allows.
 */

/** `SCREW_BUGS_FEEDBACK=0` (or false, no, off) leaves the reports' Feedback button out. */
const feedbackEnabled = Config.String('SCREW_BUGS_FEEDBACK').pipe(
  Config.map((value) => !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase())),
  Config.withDefault(true),
);

/** The local reports' feedback setting. */
export const localFeedback: Effect.Effect<RenderOptions['feedback']> = Effect.gen(function* () {
  if (!(yield* feedbackEnabled.pipe(Effect.orElseSucceed(() => true)))) return false;
  const origin = yield* cloudOrigin.pipe(Effect.orElseSucceed(() => undefined));
  return origin === undefined ? false : { origin };
});

/** The report module's renderer for the reports this copy writes: the local pages. */
export const ReportRendererLocal = Layer.unwrap(
  localFeedback.pipe(Effect.map((feedback) => reportRendererHtml({ feedback }))),
);
