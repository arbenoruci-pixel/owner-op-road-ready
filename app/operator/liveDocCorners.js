import {predictLiveDocCorners, warmDocAligner, releaseLiveDocAligner} from './docAligner.js';
import {partialPage, reviewedDocCorners} from './podCornerSuggestion.js';
import {createLiveContourReader} from './liveContourClient.js';
import {createEdgeSchedule} from './scannerAdaptation.js';

export const warmLivePageCorners = warmDocAligner;
const contours=createLiveContourReader();
const schedule=createEdgeSchedule();
let documentMissedAt=null, lastModel=null;
let generation=0;

export function releaseLivePageCorners(keepWarm=false) {
  generation++;contours.stop();schedule.reset();lastModel=null;
  documentMissedAt=null;releaseLiveDocAligner(keepWarm);
}

export function findLivePageCorners(image) {
  return liveCorners(image, false);
}

export function findLiveDocumentCorners(image) {
  return liveCorners(image, true);
}

// Match the model to the actual shutter, not a previous frame or another file.
// The only value that may follow the page to review is a small category number.
export function captureModelBucket(capture) {
  const points=capture?.livePageCorners;
  if(!lastModel || performance.now()-lastModel.time>1500 || points?.length!==4)return null;
  const matched=points.every((p,i)=>Math.hypot(p.x-lastModel.corners[i].x,p.y-lastModel.corners[i].y)<.035);
  return matched ? lastModel.bucket : null;
}

async function liveCorners(image, documentProfile) {
  const currentGeneration=generation;
  const quick=await contours.read(image,documentProfile);
  if(currentGeneration!==generation)return null;
  if(!documentProfile)lastModel=null;
  if(quick){
    if(documentProfile)documentMissedAt=null;
    if(quick.multipleSheets)return quick;
    const corners=reviewedDocCorners(quick,image.width,image.height);
    return corners ? {...quick,corners,clipped:partialPage(quick)} : null;
  }
  if(globalThis.document?.hidden)return null;
  const now=performance.now();
  let bucket;
  if(documentProfile){
    // Keep the general document/receipt workflow on its existing schedule.
    documentMissedAt??=now;
    if(now-documentMissedAt<1800 || globalThis.navigator?.onLine===false)return null;
  }else{
    bucket=schedule.needed(image,now);
    if(bucket===null)return null;
  }
  const result=await predictLiveDocCorners(image);
  if(currentGeneration!==generation || !result || globalThis.document?.hidden)return null;
  const corners=reviewedDocCorners(result,image.width,image.height);
  if(!corners)return null;
  const clipped=partialPage(result);
  if(!documentProfile && !clipped && result.confidence>=.70)lastModel={corners,bucket,time:performance.now()};
  return {...result,corners,clipped};
}
