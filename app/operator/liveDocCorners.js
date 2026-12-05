import {predictLiveDocCorners, warmDocAligner} from './docAligner.js';
import {partialPage, reviewedDocCorners} from './podCornerSuggestion.js';
import {findDocumentContour, findPaperContour, hasMultipleSheets} from './fastPaperCorners.js';

export const warmLivePageCorners = warmDocAligner;

export function findLivePageCorners(image) {
  return liveCorners(image, findPaperContour);
}

export function findLiveDocumentCorners(image) {
  return liveCorners(image, findDocumentContour);
}

async function liveCorners(image, detect) {
  if (hasMultipleSheets(image, detect === findDocumentContour)) return {multipleSheets:true};
  const quick = detect(image);
  const result = quick ? {...quick, method:'paper-contour'} : await predictLiveDocCorners(image);
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners, clipped:partialPage(result)} : null;
}
