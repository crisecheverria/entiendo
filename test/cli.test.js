import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fromRoot = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const { version } = JSON.parse(readFileSync(fromRoot('package.json'), 'utf8'));

test('--version prints the version in package.json', () => {
  assert.equal(execFileSync(process.execPath, [fromRoot('src/cli.js'), '--version'], { encoding: 'utf8' }).trim(), version);
});

test('the changelog describes this version', () => {
  assert.ok(readFileSync(fromRoot('CHANGELOG.md'), 'utf8').includes(`\n## ${version}\n`));
});
