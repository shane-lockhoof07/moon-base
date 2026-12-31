import test from 'node:test';
import assert from 'node:assert/strict';
import { framePacer } from '../pace.js';

// Frames of a `hz` screen for `ms`, with an optional camera move at each.
function run(pace, hz, ms, { from = 0, moving = false } = {}) {
  let drawn = 0, shadows = 0;
  for (let i = 0; i < ms * hz / 1000; i++) {
    const t = from + i * 1000 / hz;
    if (moving) pace.moved(t);
    const d = pace.due(t);
    if (d) { drawn++; if (d.shadows) shadows++; }
  }
  return { drawn, shadows };
}

test('a still camera is drawn at the set rate on any screen', () => {
  assert.deepEqual(run(framePacer({ fps: 30, shadowFps: 15 }), 60, 1000), { drawn: 30, shadows: 15 });
  const fast = run(framePacer({ fps: 30, shadowFps: 15 }), 144, 1000);
  assert.ok(fast.drawn >= 28 && fast.drawn <= 32, `${fast.drawn}`);
  // A screen slower than the limit is not slowed down further.
  assert.equal(run(framePacer({ fps: 30, shadowFps: 15 }), 20, 1000).drawn, 20);
});

test('a moving camera gets every frame, and then goes back', () => {
  const pace = framePacer({ fps: 30, shadowFps: 15 });
  assert.equal(run(pace, 60, 1000, { moving: true }).drawn, 60);
  assert.ok(run(pace, 60, 1000, { from: 2000 }).drawn <= 31);
});

test('force draws the next frame', () => {
  const pace = framePacer({ fps: 10, shadowFps: 10 });
  assert.ok(pace.due(0));
  assert.equal(pace.due(20), null);
  pace.force();
  assert.ok(pace.due(21));
});
