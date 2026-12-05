import {isPaperQuad, padPaperQuad} from '../../scripts/scanner-paper/paperQuality.js';

export function reviewedDocCorners(candidate, width, height) {
  const points = candidate?.corners;
  if (!Array.isArray(points) || points.length !== 4 ||
      points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)) ||
      !isPaperQuad(points, width, height)) return null;
  // The manual editor and the PDF warp both expect a clockwise perimeter.
  const [a,b,c] = points;
  if ((b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x) <= 0) return null;
  return padPaperQuad(points);
}

// The shutter accepts the displayed outline. Confirm it on the exact saved
// JPEG before using it for the PDF, especially if the phone moved on tap.
export function confirmedLiveCorners(file, capture, image, candidate) {
  if (capture.version !== 1 || !capture.file ||
      !['name','size','type','lastModified'].every(key => capture.file[key] === file[key])) return null;
  if (!(capture.width > 0 && capture.height > 0) ||
      Math.abs((capture.width / capture.height) / (image.width / image.height) - 1) > .02) return null;
  const shown = capture.livePageCorners;
  if (!isPaperQuad(shown, image.width, image.height)) return null;
  const verified = reviewedDocCorners(candidate, image.width, image.height);
  if (!verified) return null;
  const tolerance = .035 * Math.min(image.width, image.height);
  const agrees = verified.every((p,i) =>
    Math.hypot((p.x-shown[i].x)*image.width, (p.y-shown[i].y)*image.height) <= tolerance);
  return agrees ? verified : null;
}

// This proposal is displayed on the intact exposure. Only a driver's explicit
// acceptance can replace that exposure with a perspective-corrected crop.
export async function suggestPodCorners(processed, purpose, predict) {
  const manifest = processed.result.metadata.captureManifest;
  const previous = manifest.boundary;
  if ((purpose !== 'bol' && purpose !== 'pod') || !previous.needsReview ||
      previous.captureGeometry === 'capture-file-mismatch' ||
      previous.captureGeometry === 'capture-orientation-mismatch') return processed;
  let candidate;
  try {
    candidate = await predict(processed.result.displayFile);
  } catch {
    // The model is optional, including on an offline first scan.
    return processed;
  }
  const {width, height} = manifest.perspective;
  const suggestedCorners = reviewedDocCorners(candidate, width, height);
  if (suggestedCorners) manifest.boundary = {...previous, captureGeometry:'docaligner-review', suggestedCorners};
  return processed;
}
