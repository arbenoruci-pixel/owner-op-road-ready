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

// The JPEG is the source of truth at shutter time. A new physical perimeter
// can recover a page between preview updates. A model-only estimate needs a
// matching live observation before it can replace pixels in the saved PDF.
export async function readCapturedBoundary(file, capture, image, detectPaper, predict) {
  if (capture.version !== 1 || !capture.file ||
      !['name','size','type','lastModified'].every(key => capture.file[key] === file[key]) ||
      !(capture.width > 0 && capture.height > 0) ||
      Math.abs((capture.width / capture.height) / (image.width / image.height) - 1) > .02) return {};

  const {width, height} = image;
  const shown = capture.livePageCorners;
  const tolerance = .035 * Math.min(width, height);
  const agrees = (left, right) => Array.isArray(left) && Array.isArray(right) &&
    left.length === 4 && right.length === 4 &&
    left.every((p,i) => Math.hypot((p.x-right[i].x)*width, (p.y-right[i].y)*height) <= tolerance);
  const physical = reviewedDocCorners({corners:detectPaper(image)}, width, height);
  if (physical && (!shown || agrees(physical, shown))) return {confirmed:physical};

  const predicted = reviewedDocCorners(await predict(image), width, height);
  if (predicted && agrees(predicted, physical)) return {confirmed:physical};
  if (predicted && agrees(predicted, shown)) return {confirmed:predicted};
  // Start the optional editor on the fresh measurement. The driver's original
  // photo remains intact if detection failed or two readings disagreed.
  return {suggested:physical || predicted};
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
