import { Clock, Config, Duration, Effect, FileSystem, Option, Path, Schema } from 'effect';
import { SecureRandom } from 'effect/crypto';
import { hex, sha256 } from '../report/index.js';

/*
 * What the link service (`src/cli/link-service.ts`) serves: the runs whose links were given out,
 * kept as files in the user's screw-bugs folder (`userHome`), private to the user. Commands and
 * MCP servers write it, the service reads it; nothing else connects them, so either may be a
 * different version of screw-bugs than the other.
 *
 *   links/on                            the service is on (`install --keep-links`)
 *   links/running.json                  which version runs, written as it starts (`Running`)
 *   links/projects/<key>/project.json   a runs folder and the settings to serve it with (`Project`)
 *   links/projects/<key>/port           its port, chosen once by the service
 *   links/projects/<key>/runs/<job ID>  a run whose link was given out
 *   links/projects/<key>/gone           since when its runs folder is gone (a deleted worktree)
 *
 * A project appears with one rename and each run is a file of its own, so writers never undo each
 * other's work, whatever happens at once.
 */

/**
 * The user's screw-bugs folder, for `install` and the link service: `$XDG_DATA_HOME/screw-bugs`
 * (`~/.local/share/screw-bugs`), on macOS `~/Library/Application Support/screw-bugs`. None on
 * Windows, which has neither, or without a home folder. `SCREW_BUGS_HOME` puts it elsewhere, so
 * tests never touch the user's own.
 */
export const userHome = (platform: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    if (platform === 'win32') return undefined;
    const chosen = yield* envPath('SCREW_BUGS_HOME');
    if (chosen !== undefined) return chosen;
    const home = yield* envPath('HOME');
    if (platform === 'darwin')
      return home && path.join(home, 'Library', 'Application Support', 'screw-bugs');
    const data = (yield* envPath('XDG_DATA_HOME')) ?? (home && path.join(home, '.local', 'share'));
    return data && path.join(data, 'screw-bugs');
  });

/** An absolute path from the environment; undefined when unset, empty or relative. */
export const envPath = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const value = yield* Config.String(name).pipe(Config.withDefault(''), Effect.orDie);
    return path.isAbsolute(value.trim()) ? value.trim() : undefined;
  });

/**
 * The settings a project is served with, as the process that gave the link had them: where its
 * links are, whether they are https, and which Cloud its Share button uses.
 */
export const LINK_SETTINGS = [
  'SCREW_BUGS_REPORT_HOST',
  'SCREW_BUGS_HTTPS',
  'SCREW_BUGS_CLOUD_URL',
  'SCREW_BUGS_FEEDBACK',
] as const;

/** This process's `LINK_SETTINGS`, without the unset and empty ones. */
export const linkSettings = Effect.gen(function* () {
  const settings: Record<string, string> = {};
  for (const name of LINK_SETTINGS) {
    const value = yield* Config.String(name).pipe(Config.withDefault(''), Effect.orDie);
    if (value.trim() !== '') settings[name] = value.trim();
  }
  return settings;
});

/** How long a project whose runs folder is gone keeps its place, in case it comes back. */
export const GONE_KEPT = Duration.days(7);

/** A runs folder the service serves, and how. */
export const Project = Schema.Struct({
  /** The runs folder's real path. */
  root: Schema.String,
  settings: Schema.Record(Schema.String, Schema.String),
});
export type Project = typeof Project.Type;

/** Which screw-bugs serves the links, for `install` and doctor. */
export const Running = Schema.Struct({
  version: Schema.String,
  /** When it started, in milliseconds since the epoch. */
  startedAt: Schema.Number,
});
export type Running = typeof Running.Type;

const ProjectJson = Schema.fromJsonString(Project);
const RunningJson = Schema.fromJsonString(Running);

/**
 * The ports of the link service, apart from the ones other report servers use (`STABLE_PORTS`): a
 * project may also be used with an older screw-bugs, which would take the service for its own
 * server and give links to runs the service does not know.
 */
export const LINK_PORTS = { first: 42000, count: 1000 } as const;

/**
 * The key of a project: its folder and settings, so one served with other settings (another host,
 * say) is another entry with a port of its own, never silently the same one.
 */
export const projectKey = (project: Project) => {
  const settings = Object.entries(project.settings).sort(([a], [b]) => (a < b ? -1 : 1));
  const text = JSON.stringify(['screw-bugs link', project.root, settings]);
  return hex(sha256(new TextEncoder().encode(text))).slice(0, 32);
};

const KEY = /^[0-9a-f]{32}$/;

/** The ports to try for a project, in order: from the one its key picks, round the range once. */
export const portsFor = (key: string): ReadonlyArray<number> => {
  const start = Number.parseInt(key.slice(0, 8), 16);
  return Array.from(
    { length: LINK_PORTS.count },
    (_, i) => LINK_PORTS.first + ((start + i) % LINK_PORTS.count),
  );
};

const randomName = SecureRandom.SecureRandom.use((random) => random.randomBytes(8)).pipe(
  Effect.map(hex),
  Effect.provide(SecureRandom.layerWebCrypto),
);

/**
 * Writes `text` to `file` whole, through a temporary file beside it and a rename; readable by the
 * user only unless `mode` says otherwise.
 */
export const writeAtomically = (file: string, text: string, mode = 0o600) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporary = `${file}.${yield* randomName}.tmp`;
    yield* fs.writeFileString(temporary, text, { mode });
    yield* fs
      .rename(temporary, file)
      .pipe(Effect.tapError(() => fs.remove(temporary).pipe(Effect.ignore)));
  });

/** Points the symbolic link `link` at `target`, in one step also when there is one already. */
export const linkAtomically = (target: string, link: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporary = `${link}.${yield* randomName}.tmp`;
    yield* fs.symlink(target, temporary);
    yield* fs
      .rename(temporary, link)
      .pipe(Effect.tapError(() => fs.remove(temporary).pipe(Effect.ignore)));
  });

/** The registry in the user's screw-bugs folder `home`. */
export const linkRegistry = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(home, 'links');
    const projects = path.join(dir, 'projects');
    const onFile = path.join(dir, 'on');
    const runningFile = path.join(dir, 'running.json');
    const inProject = (key: string, ...parts: ReadonlyArray<string>) =>
      path.join(projects, key, ...parts);
    const provided = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
      Effect.provideService(effect, FileSystem.FileSystem, fs);
    const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));

    return {
      dir,
      /** The folder whose entries are the projects; watched by the service. */
      projects,
      isOn: exists(onFile),
      /** Turns the service on or off for every process that gives links. */
      turn: (on: boolean) =>
        Effect.gen(function* () {
          if (!on) return yield* fs.remove(onFile, { force: true });
          yield* fs.makeDirectory(projects, { recursive: true, mode: 0o700 });
          yield* fs.chmod(dir, 0o700);
          yield* fs.writeFileString(onFile, '', { mode: 0o600 });
        }),

      running: fs
        .readFileString(runningFile)
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(RunningJson)), Effect.option),
      setRunning: (running: Running) =>
        provided(writeAtomically(runningFile, JSON.stringify(running))),

      /** Adds the run `jobId` of `project`, and the project when it is new; its key. */
      add: (project: Project, jobId: string) =>
        Effect.gen(function* () {
          const key = projectKey(project);
          if (!(yield* fs.exists(inProject(key)))) {
            const temporary = path.join(projects, `.${yield* randomName}`);
            yield* fs.makeDirectory(path.join(temporary, 'runs'), { recursive: true, mode: 0o700 });
            yield* fs.writeFileString(
              path.join(temporary, 'project.json'),
              JSON.stringify({ root: project.root, settings: project.settings }),
              { mode: 0o600 },
            );
            // Fails when another process added it meanwhile: a folder with files is never replaced.
            yield* fs
              .rename(temporary, inProject(key))
              .pipe(Effect.catch(() => fs.remove(temporary, { recursive: true, force: true })));
          }
          yield* fs.writeFileString(inProject(key, 'runs', jobId), '', { mode: 0o600 });
          return key;
        }),
      /** Makes the service look at the registry now. */
      poke: Effect.flatMap(randomName, (text) =>
        fs.writeFileString(path.join(projects, '.poke'), text, { mode: 0o600 }),
      ).pipe(Effect.ignore),

      /** Every project with its key; one that cannot be read, or is not where it belongs, is skipped. */
      list: Effect.gen(function* () {
        const found: Array<{ readonly key: string; readonly project: Project }> = [];
        const names = yield* fs.readDirectory(projects).pipe(Effect.orElseSucceed(() => []));
        for (const key of names.filter((name) => KEY.test(name))) {
          const project = yield* fs
            .readFileString(inProject(key, 'project.json'))
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ProjectJson)), Effect.option);
          if (Option.isSome(project) && projectKey(project.value) === key)
            found.push({ key, project: project.value });
        }
        return found;
      }),
      /**
       * Notes that the project's runs folder is there, or is gone; once it is gone for `GONE_KEPT`,
       * the project is dropped and its port is free for another.
       */
      setThere: (key: string, there: boolean) =>
        Effect.gen(function* () {
          const file = inProject(key, 'gone');
          if (there) {
            if (yield* exists(file)) yield* fs.remove(file, { force: true });
            return;
          }
          const now = yield* Clock.currentTimeMillis;
          const text = yield* fs.readFileString(file).pipe(Effect.option);
          const since = Option.isSome(text) ? Number(text.value) : Number.NaN;
          if (!Number.isFinite(since)) return yield* provided(writeAtomically(file, `${now}\n`));
          if (now - since < Duration.toMillis(GONE_KEPT)) return;
          // Out of the list with one rename, then removed.
          const dropped = path.join(projects, `.${yield* randomName}`);
          yield* fs.rename(inProject(key), dropped);
          yield* fs.remove(dropped, { recursive: true, force: true });
        }).pipe(Effect.ignore),
      /** Whether the link of this run of the project was given out. */
      hasRun: (key: string, jobId: string) => exists(inProject(key, 'runs', jobId)),
      port: (key: string) =>
        fs.readFileString(inProject(key, 'port')).pipe(
          Effect.map((text) => (/^\d{4,5}\n?$/.test(text) ? Number(text) : undefined)),
          Effect.orElseSucceed(() => undefined),
        ),
      setPort: (key: string, port: number) =>
        provided(writeAtomically(inProject(key, 'port'), `${port}\n`)),
    };
  });
export type LinkRegistry = Effect.Success<ReturnType<typeof linkRegistry>>;
