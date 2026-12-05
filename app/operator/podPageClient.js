import {decodeImageFileV3} from '../../source/src/modules/scan/v3/imageUtilsV3.js';
import {confirmedLiveCorners, reviewedDocCorners, suggestPodCorners} from './podCornerSuggestion.js';
import {processPhoto, renderCrop, renderLiveFrame} from './podPageRenderer.js';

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

async function predictPageEdges(fullPhoto) {
  const {predictDocCorners} = await import('./docAligner.js');
  const input = await decodeImageFileV3(fullPhoto, {maxDimension:512});
  return predictDocCorners(input);
}

export async function findPodEdges(session) {
  // The manual editor's reviewFile is the intact exposure in its current rotation.
  const candidate = await predictPageEdges(session.reviewFile);
  return reviewedDocCorners(candidate, session.workingImage.width, session.workingImage.height);
}

export async function processPodPage(file, source, capture = null, purpose = null) {
  if (source === 'camera' && capture?.method === 'live-page-frame' && (purpose === 'bol' || purpose === 'pod')) {
    let corners = null;
    if (capture.livePageCorners?.length === 4) {
      try {
        const image = await decodeImageFileV3(file, {maxDimension:512});
        const {predictDocCorners} = await import('./docAligner.js');
        corners = confirmedLiveCorners(file, capture, image, await predictDocCorners(image));
      } catch {
        // A missed or unavailable second reading leaves every pixel in view.
      }
    }
    return runJob({operation:'live-frame', file, corners}, () => renderLiveFrame(file, corners));
  }
  const page = await runJob({operation:'photo', file, source, capture}, () => processPhoto(file, source, capture));
  return suggestPodCorners(page, purpose, predictPageEdges);
}

export function finalizePodCrop(session, corners) {
  const {originalFile: file, rotation, workingImage} = session;
  return runJob({operation: 'crop', file, rotation, corners}, () => renderCrop(file, rotation, corners, workingImage));
}
