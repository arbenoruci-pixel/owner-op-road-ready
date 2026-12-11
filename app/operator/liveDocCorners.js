import {predictLiveDocCorners, warmDocAligner, releaseLiveDocAligner} from './docAligner.js';
import {partialPage, reviewedDocCorners} from './podCornerSuggestion.js';
import {createLiveContourReader} from './liveContourClient.js';

export const warmLivePageCorners = warmDocAligner;
const contours=createLiveContourReader();
const missedSince=[null,null];
let generation=0;

export function releaseLivePageCorners() {
  generation++;contours.stop();missedSince.fill(null);releaseLiveDocAligner();
}

export function findLivePageCorners(image) {
  return liveCorners(image, false);
}

export function findLiveDocumentCorners(image) {
  return liveCorners(image, true);
}

async function liveCorners(image, documentProfile) {
  const slot=documentProfile?1:0;
  const currentGeneration=generation;
  const quick=await contours.read(image,documentProfile);
  if(currentGeneration!==generation)return null;
  if(quick)missedSince[slot]=null;
  if(quick?.multipleSheets)return quick;
  // A complete local outline needs no model download or model initialization.
  // Give framing a short interval before starting the optional model fallback.
  let result=quick;
  if(!result){
    const now=Date.now();missedSince[slot]??=now;
    if(now-missedSince[slot]<1800||globalThis.document?.hidden||globalThis.navigator?.onLine===false)return null;
    result=await predictLiveDocCorners(image);
  }
  if (!result) return null;
  const corners = reviewedDocCorners(result, image.width, image.height);
  return corners ? {...result, corners, clipped:partialPage(result)} : null;
}
