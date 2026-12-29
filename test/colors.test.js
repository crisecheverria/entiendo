import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { colorize, paint } from '../src/colors.js';

const OUTPUT = [
  'origin/x (0123456789) against origin/HEAD: 2 files checked, 1 worse, 0 better',
  '',
  'Got worse, biggest drop first',
  'src/a.js:1: 8.85 -> 8.72',
  'src/a.js:63:   worsened [Complex function] a: cyclomatic complexity 27 (limit 9)',
  'src/b.js:1: new file -> 9.5',
  'src/b.js:2: [Circular import] src/b.js -> src/c.js -> src/b.js',
].join('\n');

test('only adds color: the text itself stays the same', () => {
  assert.notEqual(colorize(OUTPUT), OUTPUT);
  assert.equal(stripVTControlCharacters(colorize(OUTPUT)), OUTPUT);
});

test('drops are red, gains and healthy new files green', () => {
  const lines = colorize(`${OUTPUT}\nsrc/c.js:1: improved 7 -> 8`).split('\n');
  assert.ok(lines[3].endsWith(paint('red', '8.72')));
  assert.ok(lines[5].endsWith(paint('green', '9.5')));
  assert.ok(lines[7].endsWith(`${paint('green', 'improved')} 7 -> ${paint('green', '8')}`));
});

test('titles are bold, and findings show their category', () => {
  const lines = colorize(OUTPUT).split('\n');
  assert.equal(lines[2], paint('bold', 'Got worse, biggest drop first'));
  assert.ok(lines[4].includes(`${paint('yellow', 'worsened')} ${paint('magenta', '[Complex function]')}`));
});
