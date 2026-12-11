import {measureLiveContour} from './liveContourMeasure.js';

self.onmessage=({data})=>{
  try {
    const {id,width,height,pixels,documentProfile}=data;
    if (!Number.isInteger(width)||!Number.isInteger(height)||width<2||height<2||
      width*height>1_000_000||pixels?.length!==width*height*4) throw Error('Invalid camera frame');
    self.postMessage({id,value:measureLiveContour({width,height,data:pixels},documentProfile===true)});
  } catch {self.postMessage({id:data?.id,error:true});}
};
