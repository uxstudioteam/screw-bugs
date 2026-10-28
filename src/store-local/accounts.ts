import { Effect, Layer } from 'effect';
import { AccountBook, NotImplemented } from '../core/index.js';

/**
 * Account book in SQLite at `.screw-bugs/accounts.sqlite`, using the built-in `node:sqlite` so
 * installs need no native build step.
 */
export const AccountBookLocal = (_projectRoot: string) =>
  Layer.succeed(AccountBook, {
    list: Effect.fail(new NotImplemented({ feature: 'The account book' })),
  });
