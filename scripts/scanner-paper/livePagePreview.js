// The video and shutter use the same unmirrored, upright pixels. Keep only one
// inference in flight, and invalidate it as soon as the phone or page moves.
const cadence = 130;
const maxAge = 850;
const briefMissMs = 400;
const probeWidth = 24;
const probeHeight = 32;

function sceneChanged(a, b) {
  if (!a || !b || a.length !== b.length) return true;
  let sum = 0, changed = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs(a[i] - b[i]);
    sum += diff;
    if (diff > 25) changed++;
  }
  return sum / a.length > 12 || changed / a.length > .13;
}

function smooth(current, previous) {
  if (!previous || current.some((p, i) => Math.hypot(p.x - previous[i].x, p.y - previous[i].y) > .018)) return current;
  return current.map((p, i) => ({x:p.x * .72 + previous[i].x * .28, y:p.y * .72 + previous[i].y * .28}));
}

export function guidedPageIsSharp(assessDocumentQuality, image, corners) {
  const {metrics} = assessDocumentQuality(image, {corners});
  // Use the paper interior, especially text-bearing tiles. A crisp page edge
  // or the pattern on a seat can otherwise mask blurred print.
  return metrics.mean >= 64 && metrics.sharpness >= 65 && metrics.textTileCount >= 3 &&
    metrics.textSharpness >= 48 && metrics.edgeRatio >= .003;
}

export function watchLivePage(video, predict, onOutline, {isSharp, onAutoCapture, previousCameraScene} = {}) {
  const small = document.createElement('canvas'), probe = document.createElement('canvas');
  probe.width = probeWidth; probe.height = probeHeight;
  const probeContext = probe.getContext('2d', {alpha:false, willReadFrequently:true});
  const smallContext = small.getContext('2d', {alpha:false, willReadFrequently:true});
  let stopped = false, timer, displayed = null, pending = null;
  let steady = null, triggered = false;
  let previousPage = previousCameraScene, samePreviousPage = false;

  function signature(source) {
    probeContext.drawImage(source, 0, 0, probeWidth, probeHeight);
    const bytes = probeContext.getImageData(0, 0, probeWidth, probeHeight).data;
    const result = new Uint8Array(probeWidth * probeHeight);
    for (let i = 0; i < result.length; i++) result[i] = (bytes[i*4] + bytes[i*4+1]*2 + bytes[i*4+2]) / 4;
    return result;
  }

  function clear() {
    steady = null;
    if (displayed) { displayed = null; onOutline(null); }
  }

  function invalidate() {
    if (pending) pending.invalid = true;
    clear();
  }

  function matches(frame, width, height, sig) {
    return frame.width === width && frame.height === height && !sceneChanged(frame.signature, sig);
  }

  function readyForShutter(frame, corners, sharp) {
    if (!sharp || performance.now() - frame.at > 420) { steady = null; return false; }
    if (!steady || frame.at - steady.last > 420 || sceneChanged(steady.signature,frame.signature) ||
        corners.some((p,i) => Math.hypot(p.x-steady.corners[i].x, p.y-steady.corners[i].y) > .018)) {
      steady = {corners, signature:frame.signature, first:frame.at, last:frame.at, time:frame.time, count:1};
      return false;
    }
    // When a camera freezes, timers may continue evaluating the same frame.
    if (Number.isFinite(frame.time) && steady.time === frame.time) return false;
    steady.last = frame.at; steady.time = frame.time; steady.count++;
    return steady.count >= 3 && frame.at - steady.first >= 700;
  }

  async function detect(sample, frame) {
    try {
      const result = await predict(sample);
      if (stopped || frame.invalid) return;
      if (document.hidden || performance.now() - frame.at > maxAge) { clear(); return; }
      const sig = signature(video);
      if (!matches(frame, video.videoWidth, video.videoHeight, sig)) { clear(); return; }
      if (!result?.corners) {
        // One missed reading on an unchanged page should not flash the line
        // off. A miss never extends the lifetime of the last actual detection.
        if (displayed && (performance.now() - displayed.at > briefMissMs ||
            !matches(displayed, video.videoWidth, video.videoHeight, sig))) clear();
        return;
      }
      const corners = smooth(result.corners, displayed?.corners);
      displayed = {...frame, corners};
      if (previousPage && !sceneChanged(previousPage, sig)) {
        samePreviousPage = true;
        steady = null;
        onOutline(corners, undefined, true);
        return;
      }
      previousPage = null;
      let sharp = false;
      try { sharp = isSharp?.(sample, corners); } catch { /* Keep the outline and manual shutter available. */ }
      onOutline(corners, sharp);
      if (!triggered && onAutoCapture && readyForShutter(frame, result.corners, sharp)) {
        triggered = true;
        onAutoCapture();
      }
    } catch { if (!stopped) clear(); }
    finally { if (pending === frame) pending = null; }
  }

  function tick() {
    if (stopped) return;
    try {
      const width = video.videoWidth, height = video.videoHeight;
      if (document.hidden || !width || !height || video.readyState < 2 || video.paused) { invalidate(); return; }
      const at = performance.now(), sig = signature(video);
      if (samePreviousPage && previousPage && sceneChanged(previousPage, sig)) previousPage = null;
      if (displayed && (at - displayed.at > maxAge || !matches(displayed, width, height, sig))) clear();
      if (pending) {
        if (!matches(pending, width, height, sig)) pending.invalid = true;
        return;
      }
      const scale = Math.min(1, 448 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
      if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
      smallContext.drawImage(video, 0, 0, w, h);
      const sample = smallContext.getImageData(0, 0, w, h);
      pending = {at, width, height, signature:sig, time:video.currentTime};
      void detect(sample, pending);
    } catch { invalidate(); }
    finally { if (!stopped) timer = setTimeout(tick, cadence); }
  }

  document.addEventListener('visibilitychange', invalidate);
  video.addEventListener('resize', invalidate);
  tick();
  return {
    shutterSignature() { return !stopped && !document.hidden ? signature(video) : null; },
    cornersFor(canvas) {
      if (!displayed || document.hidden || performance.now() - displayed.at > maxAge) return null;
      if (Math.abs((canvas.width / canvas.height) / (displayed.width / displayed.height) - 1) > .005) return null;
      // The shutter freezes video synchronously just before this probe. Use the
      // same video resampler here: canvas-to-canvas downsampling of dense print
      // can look like motion. The independent JPEG reading confirms the crop.
      try { return sceneChanged(displayed.signature, signature(video)) ? null : displayed.corners; }
      catch { return null; }
    },
    stop() {
      stopped = true; clearTimeout(timer); displayed = null;
      document.removeEventListener('visibilitychange', invalidate);
      video.removeEventListener('resize', invalidate);
      small.width = small.height = probe.width = probe.height = 1;
    },
  };
}
