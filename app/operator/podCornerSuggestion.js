import {isLongReceipt, isPaperQuad, padPaperQuad} from '../../scripts/scanner-paper/paperQuality.js';
import {protectPrintedMargins} from './podPageBoundary.js';

export function reviewedDocCorners(candidate, width, height) {
  const points = candidate?.corners;
  if (!Array.isArray(points) || points.length !== 4 ||
      points.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)) ||
      !(isPaperQuad(points, width, height) || candidate.narrowReceipt && isLongReceipt(points,width,height))) return null;
  // The manual editor and the PDF warp both expect a clockwise perimeter.
  const [a,b,c] = points;
  if ((b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x) <= 0) return null;
  return padPaperQuad(points);
}

// A contour may continue beyond the camera. Test the measured coordinates
// before padding so a safe, close-fitting page can still be captured.
export function partialPage(candidate) {
  return !!candidate && (candidate.clipped === true ||
    candidate.corners.some(p => Math.min(p.x,p.y,1-p.x,1-p.y) <= .004));
}

function cornersAgree(left, right, width, height, fraction = .035) {
  if (left?.length !== 4 || right?.length !== 4) return false;
  const tolerance = fraction * Math.min(width, height);
  // Both lists are clockwise, but an angled page can have two contenders
  // for the first corner when successive measurements have different scales.
  return right.some((_,offset) => left.every((p,i) => {
    const q = right[(i+offset)%4];
    return Math.hypot((p.x-q.x)*width,(p.y-q.y)*height) <= tolerance;
  }));
}

export function reviewPhotoContour(image, geometry, contour) {
  if (!contour || geometry.reason === 'capture-file-mismatch' ||
      geometry.reason === 'capture-orientation-mismatch') return geometry;
  const {width, height} = image;
  const suggestedCorners = reviewedDocCorners(contour, width, height);
  if (!suggestedCorners) return geometry;
  const clipped = partialPage(contour);
  if (!clipped && !geometry.review && cornersAgree(suggestedCorners, geometry.corners, width, height)) return geometry;
  return {
    review:true, reason:clipped ? 'partial-page-review' : 'paper-contour-review', suggestedCorners,
    corners:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],
  };
}

// The JPEG is the source of truth at shutter time. A new physical perimeter
// can recover a page between preview updates. A model-only estimate needs a
// matching live observation before it can replace pixels in the saved PDF.
export async function readCapturedBoundary(file, capture, image, detectPaper, predict, purpose = 'document') {
  if (capture.version !== 1 || !capture.file ||
      !['name','size','type','lastModified'].every(key => capture.file[key] === file[key]) ||
      !(capture.width > 0 && capture.height > 0) ||
      Math.abs((capture.width / capture.height) / (image.width / image.height) - 1) > .02) return {};

  const {width, height} = image;
  const shown = capture.livePageCorners;
  const agrees = (left, right) => cornersAgree(left, right, width, height);
  function confirm(corners) {
    // A printed box can match both readings. If the padded crop would lose
    // ink, keep the full POD in review and leave the edge editor on the frame.
    if (purpose === 'pod' && protectPrintedMargins(image, {corners, review:false}).review) return {};
    return {confirmed:corners};
  }
  const reading = detectPaper(image,shown);
  const contour = Array.isArray(reading) ? {corners:reading} : reading;
  const physical = reviewedDocCorners(contour, width, height);
  if (physical && partialPage(contour)) return {suggested:physical, clipped:true};
  // A partly bright, partly dark background can pull one edge inward.
  // Require a second observation and give the final crop more room, without
  // changing the on-screen outline or its clipped-page check.
  const mixed = contour?.mixedSurface && (purpose === 'pod' || purpose === 'bol');
  const savedOutline = physical && mixed ? padPaperQuad(contour.corners, 1.08) : physical;
  if (physical && (mixed ? cornersAgree(physical, shown, width, height, .025)
    : !shown || agrees(physical, shown))) return confirm(savedOutline);

  const model = await predict(image);
  const predicted = reviewedDocCorners(model, width, height);
  if (predicted && partialPage(model)) return {suggested:physical || predicted, clipped:!physical};
  if (predicted && agrees(predicted, physical)) return confirm(savedOutline);
  if (predicted && agrees(predicted, shown)) return confirm(predicted);
  // Start the optional editor on the fresh measurement. The driver's original
  // photo remains intact if detection failed or two readings disagreed.
  return {suggested:savedOutline || predicted};
}

// This proposal is displayed on the intact exposure. Only a driver's explicit
// acceptance can replace that exposure with a perspective-corrected crop.
export async function suggestPodCorners(processed, purpose, predict) {
  const manifest = processed.result.metadata.captureManifest;
  const previous = manifest.boundary;
  if (!purpose || !previous.needsReview ||
      previous.captureGeometry === 'multiple-sheets' ||
      previous.captureGeometry === 'partial-page-review' ||
      previous.captureGeometry === 'paper-contour-review' ||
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
  if (suggestedCorners) manifest.boundary = {...previous,
    captureGeometry:partialPage(candidate) ? 'partial-page-review' : 'docaligner-review', suggestedCorners};
  return processed;
}
