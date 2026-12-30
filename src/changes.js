import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isIgnored, loadConfig } from './config.js';
import { findBase, git, isAnalyzable, mergeBase, names, repoRoot, untrackedFiles } from './git.js';
import { reviewSource } from './review.js';
import { NEAR_COPY } from './smells.js';

const NEW_FILE_MIN_SCORE = 9;

const tryGit = (repo, args) => {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
};

const changedSince = (repo, ref) => names(git(repo, ['diff', '-z', '--name-only', '--diff-filter=d', ref]));

// Git only pairs a moved file with its old name when it knows the new one, so new files are
// announced in a copy of the index. The repository's own index stays as it is.
const withNewFiles = (repo, work) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'entiendo-index-'));
  try {
    const index = path.join(scratch, 'index');
    const own = git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
    if (existsSync(own)) copyFileSync(own, index);
    const env = { GIT_INDEX_FILE: index };
    git(repo, ['add', '--intent-to-add', '.'], env);
    return work(env);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

// The name each moved file had at the ref, by its name now.
const oldNames = (repo, ref) =>
  withNewFiles(repo, (env) => {
    const fields = names(git(repo, ['diff', '-z', '-M', '--diff-filter=R', '--name-status', ref], env));
    return new Map(Array.from({ length: fields.length / 3 }, (_, i) => [fields[i * 3 + 2], fields[i * 3 + 1]]));
  });

const uniqueSupported = (repo, files) => {
  const config = loadConfig(repo);
  return [...new Set(files)].filter((file) => isAnalyzable(file) && !isIgnored(file, config));
};

const baseKey = (finding) => `${finding.category}|${finding.function ?? ''}`;

const keyed = (findings) =>
  findings.map((finding, i) => {
    const occurrence = findings.slice(0, i).filter((other) => baseKey(other) === baseKey(finding)).length;
    return [`${baseKey(finding)}|${occurrence}`, finding];
  });

const compareFindings = (before, after) => {
  const beforeByKey = new Map(keyed(before));
  const afterByKey = new Map(keyed(after));
  const introduced = [...afterByKey].filter(([key]) => !beforeByKey.has(key)).map(([, f]) => ({ change: 'introduced', ...f }));
  const worsened = [...afterByKey]
    .filter(([key, f]) => beforeByKey.has(key) && f.penalty > beforeByKey.get(key).penalty)
    .map(([key, f]) => ({ change: 'worsened', ...f, before: beforeByKey.get(key).details }));
  const fixed = [...beforeByKey].filter(([key]) => !afterByKey.has(key)).map(([, f]) => ({ change: 'fixed', ...f }));
  return [...introduced, ...worsened, ...fixed];
};

const nearCopies = (result) => result.review.filter((f) => f.category === NEAR_COPY).length;

// Compares penalties, not scores: two very unhealthy files can round to the same score.
const verdictOf = (before, after) => {
  if (!before) return after.score >= NEW_FILE_MIN_SCORE ? 'new' : 'new-unhealthy';
  // A file loses only so much for near-copies, so one more may cost nothing: count them too.
  if (after.penalty > before.penalty + 0.005 || nearCopies(after) > nearCopies(before)) return 'degraded';
  if (after.penalty < before.penalty - 0.005) return 'improved';
  return 'stable';
};

const compareFile = async (repo, ref, file, oldName) => {
  const absolute = path.join(repo, file);
  const oldText = tryGit(repo, ['show', `${ref}:${oldName}`]);
  const after = await reviewSource(await readFile(absolute, 'utf8'), absolute);
  if (after.error) return { name: file, verdict: 'unknown', error: after.error };
  const before = oldText === null ? null : await reviewSource(oldText, absolute);
  const old = before?.error ? null : before;
  return {
    name: file,
    verdict: verdictOf(old, after),
    'old-score': old?.score ?? null,
    'new-score': after.score,
    'old-penalty': old?.penalty ?? null,
    'new-penalty': after.penalty,
    findings: compareFindings(before?.review ?? [], after.review),
  };
};

const summarize = async (repo, ref, files) => {
  const moved = files.length > 0 ? oldNames(repo, ref) : new Map();
  const results = await Promise.all(files.map((file) => compareFile(repo, ref, file, moved.get(file) ?? file)));
  const failing = results.filter((r) => r.verdict === 'degraded' || r.verdict === 'new-unhealthy');
  const unreadable = results.filter((r) => r.error);
  return {
    // A file that wasn't checked can't pass.
    quality_gates: failing.length + unreadable.length === 0 ? 'passed' : 'failed',
    metadata: { base: ref, 'checked-file-count': files.length, failing: failing.map((r) => r.name), unreadable: unreadable.map((r) => r.name) },
    results,
  };
};

export const checkUncommitted = async (repoPath) => {
  const repo = repoRoot(repoPath);
  const files = uniqueSupported(repo, [...changedSince(repo, 'HEAD'), ...untrackedFiles(repo)]);
  return summarize(repo, 'HEAD', files);
};

export const checkBranch = async (repoPath, wanted) => {
  const repo = repoRoot(repoPath);
  const baseRef = findBase(repo, wanted);
  const base = mergeBase(repo, baseRef);
  const files = uniqueSupported(repo, [...changedSince(repo, base), ...untrackedFiles(repo)]);
  return { ...(await summarize(repo, base, files)), base_ref: baseRef };
};
