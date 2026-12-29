import { styleText } from 'node:util';

const HEALTHY = 9;
const UNHEALTHY = 4;

// The caller decides whether to use color, so don't let styleText check the stream again.
export const paint = (style, text) => styleText(style, text, { validateStream: false });

const scoreStyle = (score) => {
  if (score >= HEALTHY) return 'green';
  return score >= UNHEALTHY ? 'yellow' : 'red';
};

const changeStyle = (before, after) => {
  if (Number.isNaN(Number(before))) return scoreStyle(Number(after));
  if (Number(after) === Number(before)) return 'dim';
  return Number(after) > Number(before) ? 'green' : 'red';
};

const WORD_STYLES = { introduced: 'red', worsened: 'yellow', fixed: 'green', degraded: 'red', 'new-unhealthy': 'red', improved: 'green', stable: 'dim', new: 'green', unknown: 'red', 'error:': 'red' };

const LOCATION = /^(.+?:\d+:)( .*)$/;
const SCORE_CHANGE = /^( (?:[a-z-]+ )?)(new file|-|[\d.]+) -> ([\d.]+)/;
const FIRST_WORD = /^( +)([a-z-]+:?)(?= )/;
const CATEGORY = /^( +(?:[a-z]+ )?)(\[[^\]]+\])/;
const SCORE = /^( Score | hotspot [\d.]+ \(score )([\d.]+)/;

const paintDetails = (details) =>
  details
    .replace(SCORE, (_, before, score) => before + paint(scoreStyle(Number(score)), score))
    .replace(SCORE_CHANGE, (_, start, before, after) => `${start}${before} -> ${paint(changeStyle(before, after), after)}`)
    .replace(CATEGORY, (_, start, category) => start + paint('magenta', category))
    .replace(FIRST_WORD, (all, space, word) => (Object.hasOwn(WORD_STYLES, word) ? space + paint(WORD_STYLES[word], word) : all));

const paintOther = (line) =>
  line
    .replace(/^Quality gates: (passed|failed)/, (_, result) => `Quality gates: ${paint(result === 'passed' ? 'green' : 'red', result)}`)
    .replace(/^ {2}conflict(?= )/, paint('red', '$&'))
    .replace(/NOT checked/, paint('red', '$&'));

// Colors finished output by its shape, so the plain text stays the one format to maintain.
export const colorize = (text) =>
  text
    .split('\n')
    .map((line, i, lines) => {
      const located = LOCATION.exec(line);
      if (located) return paint('dim', located[1]) + paintDetails(located[2]);
      // The summary comes first, and each section title follows an empty line.
      const isTitle = line !== '' && (i === 0 || lines[i - 1] === '');
      return isTitle ? paint('bold', paintOther(line)) : paintOther(line);
    })
    .join('\n');
