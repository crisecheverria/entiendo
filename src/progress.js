import { writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

const STDERR = 2;
const CLEAR_LINE = '\r\x1b[K';

const SILENT = { step: () => {}, stop: async () => {} };

// Shows what entiendo is doing, on stderr and only in a terminal, so piped output stays clean.
// The checks block the main thread, where a timer would freeze, so a worker draws the line.
export const startProgress = (label, { stream = process.stderr, term = process.env.TERM } = {}) => {
  if (!stream.isTTY || term === 'dumb') return SILENT;
  const worker = new Worker(new URL('./progress-worker.js', import.meta.url), { workerData: { label, columns: stream.columns || 80, useColor: stream.hasColors?.() ?? false } });
  // Progress is only a courtesy: a worker that fails must not stop the check.
  worker.on('error', () => {});
  worker.unref();
  const clear = () => writeSync(STDERR, CLEAR_LINE);
  process.once('exit', clear);
  return {
    // A still step is drawn once, so it doesn't overwrite a password prompt from git or ssh.
    step: (next, { still = false } = {}) => worker.postMessage({ label: next, still }),
    stop: async () => {
      await worker.terminate();
      process.off('exit', clear);
      clear();
    },
  };
};
