import {decodeImageFileV3} from '../../source/src/modules/scan/v3/imageUtilsV3.js';
import {readCapturedBoundary, reviewedDocCorners, suggestPodCorners} from './podCornerSuggestion.js';
import {processPhoto, renderCrop, renderLiveFrame} from './podPageRenderer.js';
import {findDocumentContour, findPaperContour, hasMultipleSheets} from './fastPaperCorners.js';

export {preparePodCrop} from './podPageRenderer.js';

// A per-page worker releases all decoded pixels when its result is returned.
// Some phones can decode a camera format on the main thread only.
async function runJob(job, fallback) {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    return fallback();
  }
  let worker, timer;
  try {
    return await new Promise((resolve, reject) => {
      worker = new Worker(new URL('./podPageWorker.js', import.meta.url), {type: 'module'});
      timer = setTimeout(() => reject(new Error('Photo worker timed out')), 20000);
      worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data.value);
      worker.onerror = () => reject(new Error('Photo worker unavailable'));
      worker.onmessageerror = () => reject(new Error('Photo worker result unavailable'));
      worker.postMessage(job);
    });
  } catch {
    // Retry with the browser's main-thread decoder after the worker is released.
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
  return fallback();
}

function contourFor(purpose) {
  return purpose === 'bol' || purpose === 'pod' ? findPaperContour : findDocumentContour;
}

async function predictPageEdges(fullPhoto, detectPaper) {
  const input = await decodeImageFileV3(fullPhoto, {maxDimension:512});
  if (hasMultipleSheets(input)) return null;
  const contour = detectPaper(input);
  if (contour) return contour;
  const {predictDocCorners} = await import('./docAligner.js');
  return predictDocCorners(input);
}

export async function findPodEdges(session, purpose = 'pod') {
  // Measure the editor's upright pixels directly. Re-encoding and shrinking
  // a partly clipped sheet before fitting can shift a tip by several pixels.
  if (hasMultipleSheets(session.workingImage)) return null;
  const detectPaper = contourFor(purpose);
  const candidate = detectPaper(session.workingImage) || await predictPageEdges(session.reviewFile, detectPaper);
  return reviewedDocCorners(candidate, session.workingImage.width, session.workingImage.height);
}

export async function readLiveFileBoundary(file, capture, purpose = 'document') {
  if (capture?.method !== 'live-page-frame') return {};
  try {
    const image = await decodeImageFileV3(file, {maxDimension:900});
    if (!hasMultipleSheets(image)) return await readCapturedBoundary(file, capture, image, contourFor(purpose), async pixels => {
      const {predictDocCorners} = await import('./docAligner.js');
      return predictDocCorners(pixels);
    }, purpose);
  } catch {
    // Keep the full original whenever its four corners cannot be confirmed.
  }
  return {};
}

export async function processPodPage(file, source, capture = null, purpose = null) {
  const enhance = purpose === 'pod' || purpose === 'bol';
  if (source === 'camera' && capture?.method === 'live-page-frame') {
    const boundary = await readLiveFileBoundary(file, capture, purpose);
    const corners = boundary.confirmed || null;
    const page = await runJob({operation:'live-frame', file, corners, enhance}, () => renderLiveFrame(file, corners, enhance));
    if (boundary.suggested) {
      const review = page.result.metadata.captureManifest.boundary;
      review.suggestedCorners = boundary.suggested;
      review.captureGeometry = boundary.clipped ? 'partial-page-review' : 'paper-contour-review';
    }
    return page;
  }
  const aspectFromEdges = Boolean(purpose);
  const receiptShape = contourFor(purpose) === findDocumentContour;
  const page = await runJob({operation:'photo', file, source, capture, aspectFromEdges, receiptShape},
    () => processPhoto(file, source, capture, aspectFromEdges, receiptShape));
  return suggestPodCorners(page, purpose, file => predictPageEdges(file, contourFor(purpose)));
}

export function finalizePodCrop(session, corners, purpose = null) {
  const {originalFile: file, rotation, workingImage} = session;
  const aspectFromEdges = Boolean(purpose);
  const enhance = purpose === 'pod' || purpose === 'bol';
  return runJob({operation: 'crop', file, rotation, corners, aspectFromEdges, enhance},
    () => renderCrop(file, rotation, corners, workingImage, aspectFromEdges, enhance));
}
