import { Effect, FileSystem, Layer, Path, PlatformError, Random, Schema, Semaphore } from 'effect';
import { AccountBook, StorageFailed } from '../core/index.js';
import { type AccountEntry, AccountsFile, SavedSession } from '../schema/index.js';
import { accountsDir, accountsFile, ensureDataDir } from './paths.js';

const isMissing = (error: unknown) =>
  error instanceof PlatformError.PlatformError && error.reason._tag === 'NotFound';

const randomHex = Random.nextIntBetween(0, 2 ** 32 - 1).pipe(
  Effect.map((n) => n.toString(16).padStart(8, '0')),
);

const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AccountsFile));
const decodeSession = Schema.decodeUnknownEffect(Schema.fromJsonString(SavedSession));
const decodeObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/**
 * The account book on disk: `.screw-bugs/accounts.json` lists the accounts (no secrets), and
 * `.screw-bugs/accounts/<label>.json` holds each one's session, written with mode 0600 in a folder
 * with mode 0700, so only the user can read them. (On Windows modes do not apply; the files get
 * the folder's access, like everything else in `.screw-bugs/`.) The whole folder ignores itself
 * for git. Changes in this process are one at a time; a change in another process at the same
 * moment may be lost, never half written.
 */
export const AccountBookLocal = (projectRoot: string) =>
  Layer.effect(
    AccountBook,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = yield* accountsFile(projectRoot);
      const dir = yield* accountsDir(projectRoot);
      const lock = yield* Semaphore.make(1);
      const sessionPath = (label: string) => path.join(dir, `${label}.json`);

      const failed = (message: string) => (cause: unknown) => new StorageFailed({ message, cause });

      /** Writes through a temporary file and a rename; `mode` is the new file's. */
      const writeAtomic = (target: string, text: string, mode: number) =>
        Effect.gen(function* () {
          const temporary = `${target}.${yield* randomHex}.tmp`;
          yield* fs.writeFileString(temporary, text, { flag: 'wx', mode });
          yield* fs.rename(temporary, target);
        }).pipe(Effect.mapError(failed(`Could not write ${target}.`)));

      const read = fs.readFileString(file).pipe(
        Effect.flatMap(decodeFile),
        Effect.catchIf(isMissing, () =>
          Effect.succeed({ version: 1, accounts: [] } as AccountsFile),
        ),
        Effect.mapError(failed(`${file} is unreadable or not valid.`)),
      );

      const write = (accounts: ReadonlyArray<AccountEntry>) =>
        Effect.gen(function* () {
          yield* ensureDataDir(projectRoot).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError(failed(`Could not create the folder of ${file}.`)),
          );
          const sorted = [...accounts].sort((a, b) => a.label.localeCompare(b.label));
          const value: AccountsFile = { version: 1, accounts: sorted };
          yield* writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`, 0o644);
        });

      return AccountBook.of({
        file,
        list: read.pipe(Effect.map((book) => book.accounts)),

        find: (label) =>
          Effect.gen(function* () {
            const listed = (yield* read).accounts.find((a) => a.label === label);
            if (listed === undefined) return undefined;
            const file = yield* fs.readFileString(sessionPath(label)).pipe(
              Effect.flatMap((text) =>
                decodeSession(text).pipe(Effect.map((session) => ({ text, session }))),
              ),
              Effect.orElseSucceed(() => undefined),
            );
            // Where and when come from the session file itself, written with it in one rename:
            // the list may be behind (a save in progress, or one whose list write failed).
            const own = file?.session.account.label === label ? file : undefined;
            return {
              entry:
                own === undefined
                  ? listed
                  : {
                      ...listed,
                      origin: own.session.account.origin,
                      savedAt: own.session.account.savedAt,
                    },
              sessionPath: sessionPath(label),
              session: own?.session,
              sessionText: own?.text,
            };
          }),

        save: (entry, session) =>
          Effect.gen(function* () {
            yield* fs
              .makeDirectory(dir, { recursive: true, mode: 0o700 })
              .pipe(Effect.mapError(failed(`Could not create ${dir}.`)));
            // A folder made by an older copy, or by hand, is made private too.
            yield* fs.chmod(dir, 0o700).pipe(Effect.ignore);
            const state = yield* decodeObject(session).pipe(
              Effect.mapError(failed('The session to save is not a JSON object.')),
            );
            const account = { label: entry.label, origin: entry.origin, savedAt: entry.savedAt };
            yield* writeAtomic(
              sessionPath(entry.label),
              `${JSON.stringify({ ...state, account }, null, 2)}\n`,
              0o600,
            );
            const others = (yield* read).accounts.filter((a) => a.label !== entry.label);
            yield* write([...others, entry]);
          }).pipe(Semaphore.withPermit(lock)),

        remove: (label) =>
          Effect.gen(function* () {
            const book = yield* read;
            const found = book.accounts.some((a) => a.label === label);
            if (found) yield* write(book.accounts.filter((a) => a.label !== label));
            const removed = yield* fs.remove(sessionPath(label)).pipe(
              Effect.as(true),
              Effect.catchIf(isMissing, () => Effect.succeed(false)),
              Effect.mapError(failed(`Could not remove ${sessionPath(label)}.`)),
            );
            return found || removed;
          }).pipe(Semaphore.withPermit(lock)),
      });
    }),
  );
