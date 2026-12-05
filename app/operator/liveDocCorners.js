import {predictLiveDocCorners, warmDocAligner} from './docAligner.js';
import {reviewedDocCorners} from './podCornerSuggestion.js';

export const warmLivePageCorners = warmDocAligner;

export async function findLivePageCorners(image) {
  const result = await predictLiveDocCorners(image);
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners} : null;
}
