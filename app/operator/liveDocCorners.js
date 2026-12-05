import {predictLiveDocCorners, warmDocAligner} from './docAligner.js';
import {reviewedDocCorners} from './podCornerSuggestion.js';

import {fastPaperCorners} from './fastPaperCorners.js';

export const warmLivePageCorners = warmDocAligner;

export async function findLivePageCorners(image) {
  const quick = fastPaperCorners(image);
  const result = quick ? {corners:quick, method:'paper-contour'} : await predictLiveDocCorners(image);
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners} : null;
}
