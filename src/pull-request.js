import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { checkAddedArchitecture } from './architecture.js';
import { checkBranch } from './changes.js';
import { findAddedDuplicates } from './duplicates.js';
import { findBase, git, isCommit, repoRoot, succeeds } from './git.js';
import { findAddedUnused } from './unused.js';

const SMALL_DROP = 0.1;

const STEPS = ['Fetching from origin', 'Checking out the branch', 'Checking code health', 'Looking for copied code', 'Looking for unused code', 'Checking imports'];

// The branch as the server has it comes first: a local one may be behind.
const findBranch = (repo, branch) => {
  const ref = [`origin/${branch}`, branch].find((name) => isCommit(repo, name));
  if (!ref) throw new Error(`no branch "${branch}" here or on origin`);
  return ref;
};

// Checks the commit out in a temporary folder that is always removed again, so the
// repository's own files, and work in progress, are left alone. Git hooks don't run.
const withCheckout = async (repo, commit, work) => {
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'entiendo-pr-')));
  const folder = path.join(scratch, 'checkout');
  const cleanUp = () => {
    succeeds(repo, ['worktree', 'remove', '--force', folder]);
    rmSync(scratch, { recursive: true, force: true });
  };
  const onInterrupt = () => {
    cleanUp();
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  try {
    git(repo, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', folder, commit]);
    return await work(folder);
  } finally {
    process.off('SIGINT', onInterrupt);
    cleanUp();
  }
};

const dropOf = (result) => result['new-penalty'] - (result['old-penalty'] ?? 0);

const isWorse = (result) => result.verdict === 'degraded' || result.verdict === 'new-unhealthy';

// Something already there got a little worse: seldom worth a comment.
const isSmall = (result) => dropOf(result) < SMALL_DROP && result.findings.every((f) => f.change !== 'introduced');

const toWorse = (result) => ({ ...result, small: isSmall(result), findings: result.findings.filter((f) => f.change !== 'fixed').sort((a, b) => b.penalty - a.penalty) });

// Every check on what a branch adds, the files that got worse most first.
// `onStep` hears what is about to run; a still step may ask for a password.
export const reviewPullRequest = async (directory, branch, { base: wanted, onStep = () => {} } = {}) => {
  const startStep = async (number, options) => {
    onStep(`${STEPS[number - 1]} (${number}/${STEPS.length})`, options);
    // The checks never let the event loop turn, so without this Ctrl+C would go unnoticed.
    await nextTurn();
  };
  const repo = repoRoot(directory);
  await startStep(1, { still: true });
  const fetched = succeeds(repo, ['fetch', '--quiet', 'origin']);
  const ref = findBranch(repo, branch);
  const base = findBase(repo, wanted);
  const commit = git(repo, ['rev-parse', `${ref}^{commit}`]).trim();
  await startStep(2);
  return withCheckout(repo, commit, async (folder) => {
    await startStep(3);
    const health = await checkBranch(folder, base);
    await startStep(4);
    const duplicates = await findAddedDuplicates(folder, { base });
    await startStep(5);
    const unused = await findAddedUnused(folder, { base });
    await startStep(6);
    const architecture = await checkAddedArchitecture(folder, { base });
    await nextTurn();
    const worse = health.results.filter(isWorse).map(toWorse).sort((a, b) => dropOf(b) - dropOf(a));
    const errors = [...health.results, ...duplicates.errors, ...unused.errors, ...architecture.errors].filter((r) => r.error).map(({ name, error }) => ({ name, error }));
    const improved = health.results.filter((r) => r.verdict === 'improved').length;
    const metadata = { 'checked-file-count': health.metadata['checked-file-count'], improved, 'duplicate-count': duplicates.metadata.total };
    return { branch: ref, base, commit, fetched, metadata, worse, duplicates: duplicates.duplicates, unused: unused.findings, architecture: architecture.findings, errors };
  });
};

const worseLines = (result) => [
  `${result.name}:1: ${result['old-score'] ?? 'new file'} -> ${result['new-score']}`,
  ...result.findings.map((f) => `${result.name}:${f.line}:   ${f.change} [${f.category}] ${f.function ? `${f.function}: ` : ''}${f.details}`),
];

const section = (title, lines) => (lines.length > 0 ? ['', title, ...lines] : []);

const findingLine = (f) => `${f.name}:${f.line}: [${f.rule}] ${f.details}`;

const duplicateLine = (d) => `${d.name}:${d.line}: lines ${d.line}-${d.endLine} also in ${d.copies.map((copy) => `${copy.name}:${copy.line}`).join(', ')}`;

export const pullRequestLines = ({ branch, base, commit, fetched, metadata, worse, duplicates, unused, architecture, errors }) => {
  const large = worse.filter((result) => !result.small);
  const small = worse.filter((result) => result.small);
  return [
    `${branch} (${commit.slice(0, 10)}) against ${base}: ${metadata['checked-file-count']} files checked, ${worse.length} worse, ${metadata.improved} better`,
    ...(fetched ? [] : ['Could not fetch from origin: this is the version fetched last, which may be old.']),
    ...section('Got worse, biggest drop first', large.flatMap(worseLines)),
    ...section('Small drops', small.map((r) => `${r.name}:1: ${r['old-score']} -> ${r['new-score']}`)),
    ...section(`Copied from another file (${metadata['duplicate-count']})`, duplicates.map(duplicateLine)),
    ...section('Not used by anything', unused.map(findingLine)),
    ...section('Imports', architecture.map(findingLine)),
    ...section('NOT checked', errors.map((e) => `${e.name}: ${e.error}`)),
  ];
};
