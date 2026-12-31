// A small npm registry for trying `screw-bugs install` and `update` with builds that are not on
// npm: it serves the tarballs of a folder (what `pnpm pack` wrote) and sends everything else on to
// npmjs. Plain Node, as it runs outside screw-bugs: in CI, and by hand on a development machine.
//
//   node .github/scripts/npm-registry.mjs <folder> <port>
//   npm_config_registry=http://127.0.0.1:<port> npx -y screw-bugs@latest install
//
// The folder is read on every request, so a newer tarball put there is the next `latest`.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const [folder, port] = process.argv.slice(2);
const upstream = 'https://registry.npmjs.org';

const packages = () => {
  const found = new Map();
  const files = readdirSync(folder).filter((file) => file.endsWith('.tgz'));
  for (const file of files) {
    const manifest = JSON.parse(
      execFileSync('tar', ['-xzOf', join(folder, file), 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    found.set(manifest.name, [...(found.get(manifest.name) ?? []), { file, manifest }]);
  }
  return found;
};
const order = (a, b) =>
  a.manifest.version.localeCompare(b.manifest.version, undefined, { numeric: true });

createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://registry').pathname).slice(1);
  if (path.startsWith('tarballs/') && !path.includes('..')) {
    response.end(readFileSync(join(folder, path.slice('tarballs/'.length))));
    return;
  }
  const versions = packages().get(path)?.sort(order);
  if (versions === undefined) {
    response.writeHead(302, { location: `${upstream}${request.url}` }).end();
    return;
  }
  const describe = ({ file, manifest }) => [
    manifest.version,
    {
      ...manifest,
      dist: {
        tarball: `http://127.0.0.1:${port}/tarballs/${file}`,
        integrity: `sha512-${createHash('sha512')
          .update(readFileSync(join(folder, file)))
          .digest('base64')}`,
      },
    },
  ];
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      name: path,
      'dist-tags': { latest: versions.at(-1).manifest.version },
      versions: Object.fromEntries(versions.map(describe)),
    }),
  );
}).listen(Number(port), '127.0.0.1');
