import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkBranch, checkUncommitted } from '../src/changes.js';

let repo;
const git = (...args) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' });

// Each is nearly the same as the others: only the name and the operator differ.
const search = (name, sign) =>
  `export function ${name}(items, target) {\n  let low = 0;\n  let high = items.length - 1;\n  let found = -1;\n  while (low <= high) {\n    const middle = Math.floor((low + high) / 2);\n    if (items[middle] ${sign} target) {\n      found = middle;\n      high = middle - 1;\n    } else {\n      low = middle + 1;\n    }\n  }\n  return found;\n}\n`;
const SEARCHES = [search('a', '>='), search('b', '>'), search('c', '<='), search('d', '<')];
const write = (functions) => writeFileSync(path.join(repo, 'a.js'), functions.join('\n'));
const verdict = async () => (await checkUncommitted(repo)).results[0];

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'entiendo-changes-'));
  git('init', '-q', '-b', 'main');
  write(SEARCHES);
  git('add', '-A');
  git('commit', '-qm', 'first');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('one more near-copy fails the check, even where it costs no more points', async () => {
  write([...SEARCHES, search('e', '===')]);
  const result = await verdict();
  assert.equal(result['new-score'], result['old-score']);
  assert.equal(result.verdict, 'degraded');
});

test('renaming or removing a near-copy does not fail the check', async () => {
  write([...SEARCHES.slice(0, 3), search('renamed', '<')]);
  assert.equal((await verdict()).verdict, 'stable');
  write(SEARCHES.slice(0, 3));
  assert.notEqual((await verdict()).verdict, 'degraded');
});

// Too deep and too many parameters: scores below 9, so as a new file it would fail.
const UNHEALTHY = `export function walk(a, b, c, d, e, f) {
${Array.from({ length: 12 }, (_, i) => `  if (a > ${i} && b > ${i} && c > ${i}) {\n    for (const x of d) {\n      if (x) {\n        while (e) {\n          f(x);\n        }\n      }\n    }\n  }\n`).join('')}}
`;
const at = (name) => path.join(repo, name);
const commitUnhealthy = () => {
  writeFileSync(at('old.js'), UNHEALTHY);
  git('add', '-A');
  git('commit', '-qm', 'unhealthy');
};
const MOVES = [
  ['git mv', () => git('mv', 'old.js', 'new.js')],
  ['mv', () => renameSync(at('old.js'), at('new.js'))],
];

for (const [how, move] of MOVES) {
  test(`moving an unhealthy file with ${how} does not fail the check`, async () => {
    commitUnhealthy();
    move();
    const status = git('status', '--porcelain').toString();
    const report = await checkUncommitted(repo);
    assert.deepEqual(report.results.map((r) => [r.name, r.verdict]), [['new.js', 'stable']]);
    assert.ok(report.results[0]['old-score'] < 9);
    assert.equal(report.quality_gates, 'passed');
    assert.equal(git('status', '--porcelain').toString(), status);
  });

  test(`making a file worse while moving it with ${how} still fails the check`, async () => {
    commitUnhealthy();
    move();
    writeFileSync(at('new.js'), UNHEALTHY.replace('a > 0 &&', 'a > 0 && a < 99 && a !== 7 &&').replace('f) {', 'f, g, h) {'));
    assert.equal((await checkUncommitted(repo)).results[0].verdict, 'degraded');
  });
}

test('a file moved on a branch is compared with its old self', async () => {
  commitUnhealthy();
  git('checkout', '-qb', 'feature');
  git('mv', 'old.js', 'new.js');
  git('commit', '-qm', 'move');
  const report = await checkBranch(repo, 'main');
  assert.deepEqual(report.results.map((r) => [r.name, r.verdict]), [['new.js', 'stable']]);
});

test('a new unhealthy file still fails the check', async () => {
  writeFileSync(at('new.js'), UNHEALTHY);
  assert.equal((await verdict()).verdict, 'new-unhealthy');
});

test('a file that cannot be read fails the check', async () => {
  writeFileSync(at('broken.js'), 'function (');
  const report = await checkUncommitted(repo);
  assert.deepEqual(report.metadata.unreadable, ['broken.js']);
  assert.equal(report.quality_gates, 'failed');
});

test('a branch is compared with the main branch, whatever its name', async () => {
  git('branch', '-m', 'main', 'master');
  git('checkout', '-qb', 'feature');
  writeFileSync(at('new.js'), 'export const a = 1;\n');
  const report = await checkBranch(repo);
  assert.equal(report.base_ref, 'master');
  assert.equal(report.results[0].verdict, 'new');
  await assert.rejects(checkBranch(repo, 'nowhere'), /unknown base "nowhere"/);
});

test('without a main branch the check asks for one', async () => {
  git('branch', '-m', 'main', 'trunk');
  await assert.rejects(checkBranch(repo), /no main branch found; name the branch to compare with/);
  assert.equal((await checkBranch(repo, 'trunk')).base_ref, 'trunk');
});
