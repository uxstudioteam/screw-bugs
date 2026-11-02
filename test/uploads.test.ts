import { NodeServices } from '@effect/platform-node';
import { describe, expect, it, layer } from '@effect/vitest';
import { Effect, FileSystem, Path } from 'effect';
import { checkUploads } from '../src/cli/uploads.js';
import {
  contentMatches,
  type FileNeeded,
  formatFilesNeeded,
  uploadTypeOf,
} from '../src/core/index.js';
import {
  ABOUT_MAX,
  type JobSpec,
  type UploadFile,
  UPLOAD_MAX_BYTES,
  uploadFilesOf,
} from '../src/schema/index.js';
import { tempRoot } from './fakes.js';

const bytes = (...parts: ReadonlyArray<string | ReadonlyArray<number>>) => {
  const out: Array<number> = [];
  for (const part of parts)
    out.push(...(typeof part === 'string' ? new TextEncoder().encode(part) : part));
  return new Uint8Array(out);
};

const sampleOf = (data: Uint8Array) => ({
  head: data.slice(0, 1024 * 1024),
  tail: data.slice(-65_557),
  size: data.length,
});

const matches = (path: string, data: Uint8Array) => contentMatches(path, sampleOf(data));

/** Small but real files of each checked type, as their magic bytes go. */
export const PDF = bytes(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
  '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);
const PNG = bytes(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0, 0, 0, 0],
  'IHDR',
  [0, 0, 0, 0],
  'IEND',
  [0xae, 0x42, 0x60, 0x82],
);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF', [0xff, 0xd9]);
const GIF = bytes('GIF89a', [1, 0, 1, 0, 0, 0, 0, 0x3b]);
const WEBP = bytes('RIFF', [20, 0, 0, 0], 'WEBPVP8 ', [0, 0, 0, 0]);
const ZIP = bytes([0x50, 0x4b, 0x03, 0x04], 'word/document.xml', [0x50, 0x4b, 0x05, 0x06], [0, 0]);

describe('upload file types', () => {
  it('names the type a file should be from its extension', () => {
    expect(uploadTypeOf('fixtures/resume.pdf')).toBe('PDF');
    expect(uploadTypeOf('a/Photo.JPG')).toBe('JPEG image');
    expect(uploadTypeOf('deck.pptx')).toBe('PowerPoint presentation');
    expect(uploadTypeOf('notes.md')).toBe('Markdown file');
    expect(uploadTypeOf('model.glb')).toBe('.glb file');
    expect(uploadTypeOf('Makefile')).toBe('file');
    expect(uploadTypeOf('.env')).toBe('file');
  });

  it('accepts files whose content matches their extension', () => {
    expect(matches('a.pdf', PDF)).toBe(true);
    expect(matches('a.png', PNG)).toBe(true);
    expect(matches('a.jpg', JPEG)).toBe(true);
    expect(matches('a.jpeg', JPEG)).toBe(true);
    expect(matches('a.gif', GIF)).toBe(true);
    expect(matches('a.gif', bytes('GIF87a', [0, 0]))).toBe(true);
    expect(matches('a.webp', WEBP)).toBe(true);
    for (const office of ['a.docx', 'a.pptx', 'a.xlsx']) expect(matches(office, ZIP)).toBe(true);
    for (const text of ['a.txt', 'a.csv', 'a.json', 'a.md'])
      expect(matches(text, bytes('Résumé, “quotes”, 日本語\nname,role\n'))).toBe(true);
  });

  it('catches content that does not match its extension', () => {
    // Text pretending to be a PDF, or a PDF cut short before its end marker.
    expect(matches('a.pdf', bytes('This is my résumé.'))).toBe(false);
    expect(matches('a.pdf', bytes('%PDF-1.4\nfake'))).toBe(false);
    expect(matches('a.pdf', PNG)).toBe(false);
    expect(matches('a.png', JPEG)).toBe(false);
    expect(matches('a.png', PNG.slice(0, 20))).toBe(false);
    expect(matches('a.jpg', PNG)).toBe(false);
    expect(matches('a.gif', bytes('GIF90a'))).toBe(false);
    expect(matches('a.webp', bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBe(false);
    expect(matches('a.docx', PDF)).toBe(false);
    expect(matches('a.xlsx', bytes([0x50, 0x4b, 0x03, 0x04], 'truncated'))).toBe(false);
    // Binary content is not text, even when it happens to be ASCII but for NUL bytes.
    expect(matches('a.txt', PNG)).toBe(false);
    expect(matches('a.csv', bytes('a,b', [0], 'c'))).toBe(false);
    expect(matches('a.json', bytes([0xff, 0xfe, 0x7b]))).toBe(false);
  });

  it('only checks the existence and size of files of other types', () => {
    expect(matches('model.glb', bytes([0, 1, 2]))).toBe(true);
    expect(matches('Makefile', PNG)).toBe(true);
  });
});

describe('files needed', () => {
  const needed: ReadonlyArray<FileNeeded> = [
    {
      path: 'fixtures/resume.pdf',
      type: 'PDF',
      about: 'A 2-page PDF résumé of a fictional product designer: name, 3 jobs, 3 projects',
      problem: 'missing',
      reason: 'missing',
    },
    {
      path: 'fixtures/photo.png',
      type: 'PNG image',
      problem: 'wrong_type',
      reason: 'not really a PNG image; its content does not match its extension',
    },
  ];

  it('lists each file with its type, why, and what it should hold, then asks for them', () => {
    expect(formatFilesNeeded(needed)).toBe(
      [
        'Nothing was started: 2 upload files are missing or unusable.',
        '- fixtures/resume.pdf (PDF): missing. About: A 2-page PDF résumé of a fictional product designer: name, 3 jobs, 3 projects',
        '- fixtures/photo.png (PNG image): not really a PNG image; its content does not match its extension',
        'Create them at those paths in the project with synthetic test content (no real personal data), then start the run again.',
      ].join('\n'),
    );
    expect(formatFilesNeeded(needed.slice(0, 1)).split('\n').at(-1)).toBe(
      'Create it at that path in the project with synthetic test content (no real personal data), then start the run again.',
    );
  });

  it('lists at most ten files, each about whole on one line', () => {
    // As long as an about may be: it is shown whole, never cut short.
    const about = `Line one\nline two ${'x'.repeat(ABOUT_MAX - 18)}`;
    expect(about).toHaveLength(ABOUT_MAX);
    const many = Array.from({ length: 13 }, (_, i): FileNeeded => ({
      path: `f/${i}.pdf`,
      type: 'PDF',
      about,
      problem: 'missing',
      reason: 'missing',
    }));
    const lines = formatFilesNeeded(many).split('\n');
    expect(lines.filter((line) => line.startsWith('- f/'))).toHaveLength(10);
    expect(lines).toContain('- and 3 more.');
    expect(lines[1]).toBe(`- f/0.pdf (PDF): missing. About: ${about.replace('\n', ' ')}`);
    expect(lines[1]).not.toContain('…');
  });

  it('says when a file skips its type check on purpose', () => {
    expect(
      formatFilesNeeded([
        {
          path: 'fixtures/fake.pdf',
          type: 'PDF',
          about: 'A text file named .pdf',
          allowMismatch: true,
          problem: 'missing',
          reason: 'missing',
        },
      ]).split('\n')[1],
    ).toBe(
      '- fixtures/fake.pdf (PDF, type check skipped on purpose): missing. About: A text file named .pdf',
    );
  });
});

const jobWith = (files: ReadonlyArray<UploadFile>): JobSpec => ({
  version: 1,
  url: 'https://a.dev',
  cases: [
    {
      id: 'up',
      title: 'Upload',
      steps: [{ action: 'upload', target: { text: 'Upload' }, files }],
    },
  ],
});

layer(NodeServices.layer)('upload files on disk', (it) => {
  it.effect('takes files in the project that are what their extension says', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* fs.makeDirectory(path.join(root, 'fixtures'), { recursive: true });
      yield* fs.writeFile(path.join(root, 'fixtures', 'resume.pdf'), PDF);
      yield* fs.writeFile(path.join(root, 'fixtures', 'model.glb'), bytes([1, 2, 3]));
      // A link that stays inside the project is fine; the browser gets the real file.
      yield* fs.symlink(path.join(root, 'fixtures', 'resume.pdf'), path.join(root, 'cv.pdf'));
      const { sources, needed } = yield* checkUploads(
        root,
        jobWith([
          'fixtures/resume.pdf',
          { path: 'fixtures/model.glb', about: 'A cube' },
          './cv.pdf',
        ]),
      );
      expect(needed).toEqual([]);
      const real = yield* fs.realPath(path.join(root, 'fixtures', 'resume.pdf'));
      expect(sources).toEqual([
        { path: 'fixtures/resume.pdf', absolute: real, size: PDF.length },
        {
          path: 'fixtures/model.glb',
          absolute: yield* fs.realPath(path.join(root, 'fixtures', 'model.glb')),
          size: 3,
        },
        { path: './cv.pdf', absolute: real, size: PDF.length },
      ]);
    }),
  );

  it.effect('lists every file that is missing, a folder, empty, too big, fake or elsewhere', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const outside = yield* tempRoot;
      const at = (name: string) => path.join(root, name);
      yield* fs.makeDirectory(at('folder.pdf'));
      yield* fs.writeFile(at('empty.txt'), new Uint8Array());
      yield* fs.writeFile(at('big.bin'), new Uint8Array());
      // Sparse: as big as it says, without writing 50 MB.
      yield* fs.truncate(at('big.bin'), UPLOAD_MAX_BYTES + 1);
      yield* fs.writeFileString(at('fake.pdf'), 'This is not a PDF, just text.');
      yield* fs.writeFile(path.join(outside, 'secret.pdf'), PDF);
      yield* fs.symlink(path.join(outside, 'secret.pdf'), at('link.pdf'));
      yield* fs.symlink(outside, at('away'));
      const { sources, needed } = yield* checkUploads(
        root,
        jobWith([
          { path: 'fixtures/resume.pdf', about: 'A 2-page PDF résumé' },
          'folder.pdf',
          'empty.txt',
          'big.bin',
          'fake.pdf',
          'link.pdf',
          'away/secret.pdf',
        ]),
      );
      expect(sources).toEqual([]);
      expect(needed).toEqual([
        {
          path: 'fixtures/resume.pdf',
          type: 'PDF',
          about: 'A 2-page PDF résumé',
          problem: 'missing',
          reason: 'missing',
        },
        { path: 'folder.pdf', type: 'PDF', problem: 'not_a_file', reason: 'a folder, not a file' },
        { path: 'empty.txt', type: 'text file', problem: 'empty', reason: 'empty' },
        {
          path: 'big.bin',
          type: '.bin file',
          problem: 'too_big',
          reason: 'too big (50.1 MB; at most 50 MB)',
        },
        {
          path: 'fake.pdf',
          type: 'PDF',
          problem: 'wrong_type',
          reason: 'not really a PDF; its content does not match its extension',
        },
        {
          path: 'link.pdf',
          type: 'PDF',
          problem: 'outside_project',
          reason: 'outside the project (it links to a file elsewhere)',
        },
        {
          path: 'away/secret.pdf',
          type: 'PDF',
          problem: 'outside_project',
          reason: 'outside the project (it links to a file elsewhere)',
        },
      ]);
    }),
  );

  it.effect('takes a file whose content does not match on purpose, and checks the rest', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      const at = (name: string) => path.join(root, name);
      yield* fs.writeFileString(at('fake.pdf'), 'This is not a PDF, just text.');
      yield* fs.writeFile(at('empty.pdf'), new Uint8Array());
      yield* fs.writeFile(at('big.pdf'), new Uint8Array());
      yield* fs.truncate(at('big.pdf'), UPLOAD_MAX_BYTES + 1);
      const { sources, needed } = yield* checkUploads(
        root,
        jobWith([
          { path: 'fake.pdf', about: 'A text file named .pdf', allowMismatch: true },
          { path: 'missing.pdf', allowMismatch: true },
          { path: 'empty.pdf', allowMismatch: true },
          { path: 'big.pdf', allowMismatch: true },
        ]),
      );
      expect(sources).toEqual([
        { path: 'fake.pdf', absolute: yield* fs.realPath(at('fake.pdf')), size: 29 },
      ]);
      expect(needed.map((f) => [f.path, f.problem, f.allowMismatch])).toEqual([
        ['missing.pdf', 'missing', true],
        ['empty.pdf', 'empty', true],
        ['big.pdf', 'too_big', true],
      ]);
    }),
  );

  it.effect('checks a file that one step allows a mismatch for and another does not', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* tempRoot;
      yield* fs.writeFileString(path.join(root, 'fake.pdf'), 'Not a PDF.');
      const spec: JobSpec = {
        version: 1,
        url: 'https://a.dev',
        cases: [
          {
            id: 'a',
            title: 'A',
            steps: [
              {
                action: 'upload',
                target: { text: 'Upload' },
                files: [{ path: 'fake.pdf', allowMismatch: true }],
              },
            ],
          },
          {
            id: 'b',
            title: 'B',
            steps: [{ action: 'upload', target: { text: 'Upload' }, files: ['fake.pdf'] }],
          },
        ],
      };
      expect(uploadFilesOf(spec.cases ?? [])).toEqual([{ path: 'fake.pdf' }]);
      const { needed } = yield* checkUploads(root, spec);
      expect(needed.map((f) => f.problem)).toEqual(['wrong_type']);
    }),
  );

  it.effect('checks nothing for a job without upload steps', () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      expect(yield* checkUploads(root, { version: 1, url: 'https://a.dev' })).toEqual({
        sources: [],
        needed: [],
      });
    }),
  );
});
