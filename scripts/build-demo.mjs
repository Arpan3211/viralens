/**
 * Turns the captured frames and captions into the demo video.
 *
 *   node scripts/demo.mjs && node scripts/build-demo.mjs
 *
 * Frames are joined at their real capture times so the video keeps the pace of
 * the session, and the captions are burned in with ffmpeg.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DIR = process.env.OUT_DIR ?? '/tmp/demo';
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';

const { frames } = JSON.parse(fs.readFileSync(path.join(DIR, 'frames.json'), 'utf8'));
const cues = JSON.parse(fs.readFileSync(path.join(DIR, 'cues.json'), 'utf8'));
if (frames.length < 10) throw new Error(`only ${frames.length} frames captured; did the browser start?`);

// One concat entry per frame, each held until the next frame was taken.
const list = [];
frames.forEach((frame, i) => {
  const next = frames[i + 1];
  const held = Math.max(0.05, (next ? next.t : frame.t + 0.4) - frame.t);
  list.push(`file '${frame.name}'`, `duration ${held.toFixed(3)}`);
});
list.push(`file '${frames[frames.length - 1].name}'`);
fs.writeFileSync(path.join(DIR, 'frames.txt'), `${list.join('\n')}\n`);

// Captions are drawn with drawtext rather than a subtitle track: one filter per
// cue, each enabled for its own time window, so nothing is rendered twice.
const wrap = (text, width = 74) => {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if ((line + ' ' + word).trim().length > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = (line + ' ' + word).trim();
    }
  }
  if (line) lines.push(line);
  return lines.join('\n');
};

const font = '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf';
const filters = cues.map((cue, i) => {
  const file = path.join(DIR, `cue${i}.txt`);
  fs.writeFileSync(file, wrap(cue.text));
  const from = Math.max(0, cue.start).toFixed(2);
  const to = Math.max(cue.start + 0.8, cue.end).toFixed(2);
  return [
    'drawtext',
    [
    `fontfile=${font}`,
    `textfile=${file}`,
    'fontcolor=white',
    'fontsize=23',
    'line_spacing=8',
    'box=1',
    'boxcolor=0x1a1a1a@0.82',
    'boxborderw=18',
    'x=(w-text_w)/2',
    'y=h-text_h-64',
    `enable=between(t\\,${from}\\,${to})`,
    ].join(':'),
  ].join('=');
});

const out = path.join(DIR, 'viralens-demo.mp4');
execFileSync(
  FFMPEG,
  [
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', path.join(DIR, 'frames.txt'),
    '-vf', `fps=30,scale=1280:800:flags=lanczos,${filters.join(',')}`,
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
console.log(`wrote ${out} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB, ${cues.length} captions)`);
