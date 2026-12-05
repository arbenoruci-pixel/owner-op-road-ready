import {predictLiveDocCorners, warmDocAligner} from './docAligner.js';
import {partialPage, reviewedDocCorners} from './podCornerSuggestion.js';
import {findPaperContour} from './fastPaperCorners.js';

export const warmLivePageCorners = warmDocAligner;

export async function findLivePageCorners(image) {
  const quick = findPaperContour(image);
  const result = quick ? {...quick, method:'paper-contour'} : await predictLiveDocCorners(image);
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners, clipped:partialPage(result)} : null;
}
