import { writeSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { paint } from './colors.js';

const STDERR = 2;
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 100;

const started = Date.now();
let step = { label: workerData.label, still: false };
let drawn = null;
let frame = 0;

parentPort.on('message', (next) => {
  step = next;
});

const lineOf = ({ label, still }) => (still ? `${FRAMES[0]} ${label}...` : `${FRAMES[frame % FRAMES.length]} ${label}... ${Math.floor((Date.now() - started) / 1000)}s`);

const colored = (line) => (workerData.useColor ? paint('cyan', line.slice(0, 1)) + line.slice(1).replace(/\d+s$/, paint('dim', '$&')) : line);

// process.stderr would go through the blocked main thread; writeSync goes straight to the terminal.
setInterval(() => {
  if (step.still && drawn === step) return;
  writeSync(STDERR, `\r\x1b[K${colored(lineOf(step).slice(0, workerData.columns - 1))}`);
  drawn = step;
  frame += 1;
}, FRAME_MS);
