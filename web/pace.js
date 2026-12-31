// Which of the browser's animation frames to draw.
//
//   fps        how often to draw while the camera stands still
//   shadowFps  how often to redraw the shadows then
//
// The times are the ones requestAnimationFrame gives, in milliseconds.
const CAMERA_MS = 300;    // how long a camera move counts, after its last change
const SLACK_MS = 4;       // frames come a little early or late

export function framePacer({ fps, shadowFps }) {
  let drawn = -Infinity, shadows = -Infinity, camera = -Infinity;
  return {
    // The camera moved: draw every frame for a moment.
    moved(now) { camera = now; },
    // The canvas was cleared: draw the next frame whatever the time.
    force() { drawn = -Infinity; },
    // null, or { shadows } when this frame should be drawn.
    due(now) {
      if (now - camera > CAMERA_MS && now - drawn < 1000 / fps - SLACK_MS) return null;
      drawn = now;
      const s = now - shadows >= 1000 / shadowFps - SLACK_MS;
      if (s) shadows = now;
      return { shadows: s };
    },
  };
}
