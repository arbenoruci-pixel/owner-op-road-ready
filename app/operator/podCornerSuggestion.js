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
