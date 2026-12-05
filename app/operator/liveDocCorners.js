import {predictLiveDocCorners, warmDocAligner} from './docAligner.js';
import {partialPage, reviewedDocCorners} from './podCornerSuggestion.js';
import {findPaperContour, hasMultipleSheets} from './fastPaperCorners.js';

export const warmLivePageCorners = warmDocAligner;

export async function findLivePageCorners(image) {
  if (hasMultipleSheets(image)) return {multipleSheets:true};
  const quick = findPaperContour(image);
  const result = quick ? {...quick, method:'paper-contour'} : await predictLiveDocCorners(image);
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners, clipped:partialPage(result)} : null;
}
