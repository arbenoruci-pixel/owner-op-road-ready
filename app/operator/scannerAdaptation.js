// A device-level estimate of when the optional edge model is useful.
// Six bounded scores: three background types in normal and dim light.
// No image, geometry, identifier, document content or timestamp is persisted.
const key='rr:stop-scanner:edge-scores:v1';
function scores(storage){
  try{
    const values=JSON.parse((storage || globalThis.localStorage).getItem(key));
    if(Array.isArray(values) && values.length===6 && values.every(n=>Number.isInteger(n)&&Math.abs(n)<=100))return values;
  }catch{/* Private browsing and full storage use the default schedule. */}
  return [0,0,0,0,0,0];
}

export function cameraConditions({data,width,height}){
  if(!data || width<48 || height<48 || data.length!==width*height*4)return null;
  const luma=i=>(data[i]+2*data[i+1]+data[i+2])>>2;
  let center=0,rim=0,texture=0,light=0,dark=255;
  // A sparse grid is enough to distinguish patterned fabric from a pale desk.
  for(let j=0;j<16;j++)for(let i=0;i<16;i++){
    const k=4*(Math.floor((j+.5)*height/16)*width+Math.floor((i+.5)*width/16));
    const y=luma(k);
    if(i===0 || i===15 || j===0 || j===15){
      rim+=y;
      texture+=Math.abs(y-luma(k+4))+Math.abs(y-luma(k+4*width));
    }else if(i>=3 && i<13 && j>=3 && j<13){
      center+=y;light=Math.max(light,y);dark=Math.min(dark,y);
    }
  }
  // Thin rows of print can fall between the grid points. Check a finer
  // sample of the interior before classifying a pale exposure as blank.
  if(light-dark<12){
    for(let y=height>>2;y<height*.75 && light-dark<12;y+=3){
      for(let x=width>>2;x<width*.75;x+=5){
        const value=luma(4*(y*width+x));
        light=Math.max(light,value);dark=Math.min(dark,value);
      }
    }
  }
  if(light<55 || light-dark<12)return null;
  const surface=texture/120>=10 ? 0 : center/100-rim/60<48 ? 1 : 2;
  return (center/100<135?3:0)+surface;
}

export function modelDelay(bucket,storage){
  const base=[320,310,560,300,300,460][bucket];
  return Math.round(base*(1-.75*scores(storage)[bucket]/100));
}

// Credit a model-assisted page once on acceptance, or reduce its weight
// after a replacement or edge correction. Old outcomes decay on each review.
// Only the scheduling delay changes. The camera's safety checks stay fixed.
export function createPageFeedback(storage){
  const pending=new WeakMap();
  return {
    track(page,bucket){
      if(page && Number.isInteger(bucket) && bucket>=0 && bucket<6)pending.set(page,bucket);
    },
    review(page,accepted){
      if(!pending.has(page))return;
      const bucket=pending.get(page);pending.delete(page);
      if(accepted && (page.needsReview || page.softPrint || page.smallPrintReview || page.partialPage || page.issue))return;
      try{
        const values=scores(storage);
        values[bucket]=Math.round(.65*values[bucket]+(accepted?35:-35));
        (storage || globalThis.localStorage).setItem(key,JSON.stringify(values));
      }catch{/* Scan, save and retry remain available even without preferences. */}
    },
  };
}

// Intermittent misses on a textured background also warrant help. A complete
// contour always wins this frame, even when the model is already running.
export function createEdgeSchedule(storage){
  let misses=[],delays=[],started=false;
  function reset(){misses=[];delays=[];started=false;}
  function needed(image,now){
    const bucket=cameraConditions(image);
    if(bucket===null)return null;
    if(started)return bucket;
    misses=misses.filter(t=>t>=now-1200 && t<=now);
    misses.push(now);
    delays[bucket]??=modelDelay(bucket,storage);
    if(misses.length<2 || now-misses[0]<delays[bucket])return null;
    started=true;
    return bucket;
  }
  return {needed,reset};
}
