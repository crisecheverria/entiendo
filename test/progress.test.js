import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const progressUrl = new URL('../src/progress.js', import.meta.url).href;

// Blocks the main thread like the real checks do.
const drawWhileBlocked = (stream, step = '') => {
  const script = `
    import { startProgress } from ${JSON.stringify(progressUrl)};
    const progress = startProgress('Working', { stream: ${stream}, term: 'xterm' });
    ${step}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    await progress.stop();
    console.log('result');`;
  return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
};

test('keeps moving while the main thread is blocked, and clears its line', () => {
  const { stdout, stderr } = drawWhileBlocked('{ isTTY: true, columns: 80 }');
  assert.ok(stderr.split('Working...').length > 3);
  assert.ok(stderr.endsWith('\r\x1b[K'));
  assert.equal(stdout, 'result\n');
});

test('draws a still step once', () => {
  const { stderr } = drawWhileBlocked('{ isTTY: true, columns: 80 }', "progress.step('Fetching', { still: true });");
  assert.equal(stderr.split('Fetching').length, 2);
});

test('writes nothing outside a terminal', () => {
  assert.equal(drawWhileBlocked('{ isTTY: false }').stderr, '');
});
