#!/usr/bin/env node
// Keep this file to syntax every Node version can parse, so people on an old Node get a plain
// message instead of a syntax error. The minimum comes from "engines" in package.json.
import { readFileSync } from 'fs';

var pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
var minimum = /(\d+)\.(\d+)\.(\d+)/.exec(pkg.engines.node).slice(1).map(Number);
var current = process.versions.node.split('.').map(Number);

function isOldNode() {
  for (var i = 0; i < 3; i++) {
    if (current[i] !== minimum[i]) return current[i] < minimum[i];
  }
  return false;
}

if (isOldNode()) {
  console.error(
    'screw-bugs needs Node.js ' +
      minimum.join('.') +
      ' or newer, but this is Node.js ' +
      process.versions.node +
      '.\n' +
      'Install the current LTS release from https://nodejs.org, then run the command again.',
  );
  process.exit(1);
}

import('../dist/cli/main.js');
