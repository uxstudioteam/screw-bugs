#!/usr/bin/env bash
# Packs both packages into the folder $1, and the same build as version 999.0.0 into $2, for
# `.github/scripts/npm-registry.mjs`.
set -euo pipefail
first=$1 newer=$2
mkdir -p "$first" "$newer"
pnpm --filter @screw-bugs/core pack --pack-destination "$first" > /dev/null
pnpm pack --pack-destination "$first" > /dev/null
version=$(node -p 'require("./package.json").version')
for name in screw-bugs-core screw-bugs; do
  work=$(mktemp -d)
  tar -xzf "$first/$name-$version.tgz" -C "$work"
  # The version itself, and screw-bugs' dependency on core at exactly its own.
  node -e '
    const fs = require("fs");
    const file = process.argv[1];
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.version = "999.0.0";
    if (manifest.dependencies["@screw-bugs/core"]) manifest.dependencies["@screw-bugs/core"] = "999.0.0";
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  ' "$work/package/package.json"
  tar -czf "$newer/$name-999.0.0.tgz" -C "$work" package
  rm -rf "$work"
done
