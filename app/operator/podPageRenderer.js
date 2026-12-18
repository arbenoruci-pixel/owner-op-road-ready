import {finishDocumentPaper} from './documentFinish.js';
import {recoverPageBoundary} from './podPageBoundary.js';
import {reviewPhotoContour} from './podCornerSuggestion.js';
import {findDocumentContour, findPaperContour, hasMultipleSheets} from './fastPaperCorners.js';
import {cleanPodExterior} from './podExterior.js';
import {scannerEngineV3} from '../../source/src/modules/scan/v3/ScannerEngineV3.js';
import {podCaptureGeometry} from '../../source/src/modules/scan/v3/captureGeometryV1104110.js';
import {cleanupDocumentPaper} from '../../scripts/scanner-paper/paperQuality.js';
import {assessDocumentQuality, normalizePaperLighting} from '../../source/src/modules/scan/v3/DocumentQualityV11036.js';
import {autoOrientDocumentV10943} from '../../source/src/modules/scan/v3/DocumentOrientationV10943.js';
import {warpPerspectiveV10934} from '../../source/src/modules/scan/v3/PerspectiveEngineV10934.js';
import {decodeImageFileV3, imageDataToFileV3, rotateImageDataClockwiseV3} from '../../source/src/modules/scan/v3/imageUtilsV3.js';
import {preserveCornerOrderV3, rotateCornersClockwiseV3} from '../../source/src/modules/scan/v3/scannerTypesV3.js';

function rotate(image, degrees) {
  for (let angle = 0; angle < degrees; angle += 90) image = rotateImageDataClockwiseV3(image);
  return image;
}

function rotatePoints(points, degrees) {
  for (let angle = 0; angle < degrees; angle += 90) points = rotateCornersClockwiseV3(points);
  return points;
}

// The PDF embeds this color JPEG. Keep the scanner's resolution, geometry and
// ink-preserving lighting settings, and encode only the image the driver uses.
async function renderPage(source, corners, allowAutoRotation, preserveExposure = false, aspectFromEdges = false, enhance = false) {
  const quality = assessDocumentQuality(source, {corners});
  let page = preserveExposure ? source : warpPerspectiveV10934(source, corners, {
    maxDimension: aspectFromEdges ? scannerEngineV3.maxFinalInputDimension : scannerEngineV3.maxOutputDimension,
    maxPixels: aspectFromEdges ? 12_000_000 : undefined, maxUpscale: 1,
    // A slightly curled page can make a one-pixel corner change switch from
    // Letter to Legal. Keep driver documents at the measured edge proportions.
    aspectFromEdges, snapToStandard: !aspectFromEdges, snapTolerance: .095, usLetterBias: true, trimRatio: 0,
    bicubicMaxPixels: 6200000,
  });
  let rotation = 0;
  if (allowAutoRotation && !preserveExposure) {
    const oriented = autoOrientDocumentV10943(page, {
      deskew: false, pageFormat: page.pageFormat, pageFormatLabel: page.pageFormatLabel,
    });
    rotation = oriented.rotationDegrees || 0;
    page = oriented.image;
  }

  // The original remains available for retakes and manual crops. Never
  // clean an uncertain boundary or apply the freight filter to receipts.
  const finished = enhance ? finishDocumentPaper(page, {confirmed:!preserveExposure}) : null;
  const pixels = finished ? finished.image : preserveExposure ? page :
    aspectFromEdges ? cleanupDocumentPaper(page,{interpolateGains:true}) : normalizePaperLighting(page);
  const displayFile = await imageDataToFileV3(pixels, 'pod-page.jpg', finished && !preserveExposure ? .86 : .985);
  return {
    displayFile,
    metadata: {
      documentQualityV11036: quality, softPrint: finished?.soft === true,
      captureManifest: {autoRotation: rotation, perspective: {width: page.width, height: page.height}, boundary: {}},
    },
  };
}

export async function processPhoto(file, source, capture, aspectFromEdges = false, receiptShape = false) {
  const session = await scannerEngineV3.prepare(file, {source, fastProcess: true});
  const image = session.workingImage;
  const initial = podCaptureGeometry(file, image, capture, session.detection);
  const recovered = recoverPageBoundary(image, session.detection, initial, capture);
  let geometry = recovered;
  if (aspectFromEdges) {
    const detectPaper = receiptShape ? findDocumentContour : findPaperContour;
    geometry = hasMultipleSheets(image)
      ? {review:true, reason:'multiple-sheets', corners:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]}
      : reviewPhotoContour(image, recovered, detectPaper(image));
  }
  const corners = preserveCornerOrderV3(geometry.corners);
  const [first, next] = corners;
  const degrees = Math.abs(Math.atan2((next.y - first.y) * image.height, (next.x - first.x) * image.width) * 180 / Math.PI);
  const tilt = Math.min(degrees % 90, 90 - degrees % 90);
  const pageSource = geometry.reason === 'pod-confirmed-paper' && !geometry.review
    ? cleanPodExterior(image, session.detection.outerSheet) : image;
  const result = await renderPage(pageSource, corners, tilt >= 12, geometry.review, aspectFromEdges, aspectFromEdges && !receiptShape);
  const manifest = result.metadata.captureManifest;
  const rotation = manifest.autoRotation;
  manifest.boundary = {needsReview: geometry.review, captureGeometry: geometry.reason};
  if (geometry.suggestedCorners) manifest.boundary.suggestedCorners = rotatePoints(geometry.suggestedCorners, rotation);
  return {result, corners: rotatePoints(corners, rotation), rotation};
}

export async function renderLiveFrame(file, confirmed, enhance = false) {
  const image = await decodeImageFileV3(file, {maxDimension:scannerEngineV3.maxFinalInputDimension});
  const corners = confirmed || [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
  const result = await renderPage(image, corners, false, !confirmed, true, enhance);
  result.metadata.captureManifest.boundary = {
    needsReview: !confirmed, captureGeometry: confirmed ? 'live-page-confirmed' : 'live-page-full',
  };
  return {result, corners, rotation:0};
}

export async function renderCrop(file, rotation, corners, previewOnDecodeFailure, aspectFromEdges = false, enhance = false) {
  let image;
  try {
    image = await decodeImageFileV3(file, {maxDimension: scannerEngineV3.maxFinalInputDimension});
    image = rotate(image, rotation);
  } catch (error) {
    if (!previewOnDecodeFailure) throw error;
    image = previewOnDecodeFailure; // Already oriented by the manual editor.
  }
  return renderPage(image, preserveCornerOrderV3(corners), false, false, aspectFromEdges, enhance);
}

export async function preparePodCrop(file, rotation, corners, suggestedCorners) {
  const source = await decodeImageFileV3(file, {maxDimension: scannerEngineV3.maxPreviewDimension});
  const workingImage = rotate(source, rotation);
  const reviewFile = await imageDataToFileV3(workingImage, 'pod-edge-review.jpg', .97);
  const editableCorners = suggestedCorners || corners;
  return {
    id: 'pod-edge-review', source: 'page-review', originalFile: file, rotation, workingImage, reviewFile,
    corners: editableCorners, detection: {corners: editableCorners},
  };
}

// Re-read faint ink from the original exposure within the exact page the
// driver accepted. Rotated and manually adjusted crops use the same geometry.
export async function receiptSourcePixels({original,rotation,corners,needsReview}) {
  if (needsReview) return original;
  const raw = await decodeImageFileV3(original, {maxDimension:scannerEngineV3.maxFinalInputDimension});
  const oriented = rotate(raw,rotation);
  const page = warpPerspectiveV10934(oriented, preserveCornerOrderV3(corners), {
    maxDimension:scannerEngineV3.maxFinalInputDimension, maxPixels:12_000_000, maxUpscale:1,
    aspectFromEdges:true, snapToStandard:false, trimRatio:0,
    bicubicMaxPixels:6200000,
  });
  return imageDataToFileV3(page,'receipt-source.png');
}
