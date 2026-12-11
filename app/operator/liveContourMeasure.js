import {findDocumentContour,findPaperContour,hasMultipleSheets} from './fastPaperCorners.js';

// The live worker and compatibility fallback use exactly the same geometry.
export function measureLiveContour(image,documentProfile=false) {
  if (hasMultipleSheets(image,documentProfile)) return {multipleSheets:true};
  const result=(documentProfile?findDocumentContour:findPaperContour)(image);
  return result ? {...result,method:'paper-contour'} : null;
}
