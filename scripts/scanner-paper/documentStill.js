// A still may use a different lens, crop, focus or exposure from the preview.
// Compare both in a common pixel grid before passing its corners to the PDF.
function luminance(image) {
  const values = new Uint8Array(image.width * image.height);
  for (let i=0; i<values.length; i++) {
    values[i] = (image.data[4*i] + 2*image.data[4*i+1] + image.data[4*i+2]) >> 2;
  }
  return values;
}

function edgeMatch(preview, still, width, roi, dx, dy, step) {
  let common=0, previewEnergy=0, stillEnergy=0, count=0;
  for (let y=roi.top; y<roi.bottom; y+=step) for (let x=roi.left; x<roi.right; x+=step) {
    const i=y*width+x, j=i+dy*width+dx;
    const px=preview[i+1]-preview[i-1], py=preview[i+width]-preview[i-width];
    const sx=still[j+1]-still[j-1], sy=still[j+width]-still[j-width];
    common+=px*sx+py*sy;
    previewEnergy+=px*px+py*py;
    stillEnergy+=sx*sx+sy*sy;
    count++;
  }
  // High-resolution downsampling suppresses aliasing from bars that makes a
  // thumbnail look artificially crisp. Judge focus on the native tiles.
  if (previewEnergy<=24*count || stillEnergy<.40*previewEnergy) return 0;
  return common/Math.sqrt(previewEnergy*stillEnergy);
}

// Check local strokes at the actual video resolution. Blurry fine print can
// still look sharp when the whole page is reduced to the alignment thumbnail.
function strokeEnergy(ctx, source, imageWidth, imageHeight, corners, offset, footprint, paper=false) {
  const size=96;
  // Sparse continuation sheets often have print only at the top and bottom.
  const columns=paper?4:3,rows=paper?5:4;
  if(ctx.canvas){ctx.canvas.width=size*columns;ctx.canvas.height=size*rows;}
  ctx.imageSmoothingQuality='high';
  const [tl,tr,br,bl]=corners;
  for(let row=0;row<rows;row++) for(let col=0;col<columns;col++) {
    const u=paper ? .14+.24*col : .27+.25*col,v=(paper ? .10 : .18)+.2*row;
    const x=(1-v)*((1-u)*tl.x+u*tr.x)+v*((1-u)*bl.x+u*br.x)+offset.x;
    const y=(1-v)*((1-u)*tl.y+u*tr.y)+v*((1-u)*bl.y+u*br.y)+offset.y;
    const sw=imageWidth*footprint.x, sh=imageHeight*footprint.y;
    ctx.drawImage(source,x*imageWidth-sw/2,y*imageHeight-sh/2,sw,sh,col*size,row*size,size,size);
  }
  const atlas=ctx.getImageData(0,0,size*columns,size*rows), pixels=luminance(atlas);
  let total=0;
  for(let y=1;y<atlas.height-1;y+=2) for(let x=1;x<atlas.width-1;x++) {
    if(y%size<=1||y%size>=size-2||x%size<=1||x%size>=size-2) continue;
    const i=y*atlas.width+x;
    const dx=pixels[i+1]-pixels[i-1], dy=pixels[i+atlas.width]-pixels[i-atlas.width];
    const energy=dx*dx+dy*dy;
    if(!paper || energy>=24*24) total+=energy;
  }
  return total;
}

function stillAlignment(frame, photo, corners, deadline=null, burst=null, paper=!!burst) {
  const width=photo.naturalWidth || photo.videoWidth || photo.width, height=photo.naturalHeight || photo.videoHeight || photo.height;
  if (corners?.length!==4 || width<frame.width || height<frame.height ||
      Math.abs((width/height)/(frame.width/frame.height)-1)>.012) return null;
  const adjacent=deadline!==null;
  const scale=Math.min(1,(paper?448:adjacent?288:480)/Math.max(frame.width,frame.height));
  const canvas=document.createElement('canvas');
  const w=canvas.width=Math.round(frame.width*scale), h=canvas.height=Math.round(frame.height*scale);
  try {
    if (Math.min(w,h)<24) return null;
    const ctx=canvas.getContext('2d',{willReadFrequently:true,alpha:false});
    ctx.imageSmoothingEnabled=true;
    ctx.imageSmoothingQuality=adjacent&&!burst?'low':'high';
    // The full-size canvas can be reused for each winner. Keep comparing
    // every candidate with the original shutter, never with a moving target.
    let preview=burst?.preview;
    if(!preview) {
      ctx.drawImage(frame,0,0,w,h);
      preview=luminance(ctx.getImageData(0,0,w,h));
      if(burst) burst.preview=preview;
    }
    ctx.drawImage(photo,0,0,w,h);
    const still=luminance(ctx.getImageData(0,0,w,h));
    if(adjacent && performance.now()>=deadline) return null;
    const xs=corners.map(p=>p.x*w), ys=corners.map(p=>p.y*h);
    const left=Math.min(...xs), top=Math.min(...ys), dx=Math.max(...xs)-left, dy=Math.max(...ys)-top;
    const interior={left:Math.max(4,Math.round(left+.18*dx)),right:Math.min(w-4,Math.round(left+.82*dx)),
      top:Math.max(4,Math.round(top+.18*dy)),bottom:Math.min(h-4,Math.round(top+.82*dy))};
    let shiftX=0,shiftY=0,best=edgeMatch(preview,still,w,interior,0,0,3);
    // Correct a tiny translation between exposures; reject larger motion.
    if(best<.95) for(let y=-2;y<=2;y++) for(let x=-2;x<=2;x++) {
      const score=edgeMatch(preview,still,w,interior,x,y,3);
      if(score>best){best=score;shiftX=x;shiftY=y;}
    }
    // The neighboring video exposure is expendable. Reject local changes to
    // printed fields even if two forms share most of their layout.
    if(adjacent || paper) {
      if(best<.92 || Math.abs(shiftX)>1 || Math.abs(shiftY)>1) return null;
      const region=paper?{left:Math.max(4,left),right:Math.min(w-4,left+dx),
        top:Math.max(4,top),bottom:Math.min(h-4,top+dy)}:interior;
      const cells=paper?24:8;
      const stepX=(region.right-region.left)/cells, stepY=(region.bottom-region.top)/cells;
      for(let j=0;j<cells;j++) for(let i=0;i<cells;i++) {
        const patch={left:Math.round(region.left+stepX*i),right:Math.round(region.left+stepX*(i+1)),
          top:Math.round(region.top+stepY*j),bottom:Math.round(region.top+stepY*(j+1))};
        const printed=edgeMatch(preview,preview,w,patch,0,0,1) || (paper && edgeMatch(still,still,w,patch,0,0,1));
        if(printed && edgeMatch(preview,still,w,patch,shiftX,shiftY,1)<.82) return null;
      }
    }
    const full={left:4,right:w-4,top:4,bottom:h-4};
    if(best<.84 || edgeMatch(preview,still,w,full,shiftX,shiftY,1)<.84) return null;
    const offset={x:shiftX/w,y:shiftY/h};
    const aligned=corners.map(p=>({x:p.x+offset.x,y:p.y+offset.y}));
    if(aligned.some(p=>p.x<0||p.x>1||p.y<0||p.y>1)) return null;
    if(adjacent && performance.now()>=deadline) return null;
    const footprint={x:96/frame.width,y:96/frame.height};
    const original=burst?.original ?? strokeEnergy(ctx,frame,frame.width,frame.height,corners,{x:0,y:0},footprint,paper);
    const candidate=strokeEnergy(ctx,photo,width,height,corners,offset,footprint,paper);
    if(burst) {
      burst.original=original;
      if(!original || candidate<original*1.12 || candidate<=(burst.best||0)) return null;
      burst.best=candidate;
      return aligned;
    }
    const larger=width>frame.width*1.10 && height>frame.height*1.10;
    // At the same size keep the shutter frame unless the still is sharper.
    return original>0 && candidate>=original*(larger ? .93 : 1.12) ? aligned : null;
  } finally {
    canvas.width=canvas.height=1;
  }
}

export function verifiedDocumentStill(frame,photo,corners) {
  return !!stillAlignment(frame,photo,corners);
}

const cameras=new WeakMap();
export function prepareDocumentCamera(track) {
  if(track?.readyState!=='live' || typeof ImageCapture!=='function' || cameras.has(track)) return;
  try {
    const camera=new ImageCapture(track);
    if(typeof camera.takePhoto!=='function') return;
    const state={camera,settings:undefined};
    cameras.set(track,state);
    // Read the supported native size while the driver frames the page.
    // For very large sensors, let the browser pick its normal still mode.
    if(typeof camera.getPhotoCapabilities==='function') {
      Promise.resolve(camera.getPhotoCapabilities()).then(caps=>{
        const width=caps?.imageWidth?.max,height=caps?.imageHeight?.max;
        if(width>0 && height>0 && width*height<=16_000_000) {
          state.settings={imageWidth:width,imageHeight:height};
        }
      }).catch(()=>{});
    }
  } catch { /* The video frame is always available. */ }
}

export async function takeDocumentStill(track,frame,corners,isCurrent,paper=false) {
  if (track?.readyState!=='live' || !corners || !isCurrent()) return null;
  prepareDocumentCamera(track);
  const state=cameras.get(track);
  if(!state) return null;
  let url,timer;
  try {
    const deadline=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Camera still timed out')),1100);
    });
    const capture=state.settings?state.camera.takePhoto(state.settings):state.camera.takePhoto();
    const blob=await Promise.race([capture,deadline]);
    if(!isCurrent() || !['image/jpeg','image/png','image/webp'].includes(blob.type) || !blob.size || blob.size>25*1024*1024) return null;
    url=URL.createObjectURL(blob);
    const photo=new Image();
    photo.src=url;
    await Promise.race([photo.decode(),deadline]);
    if(!isCurrent()) return null;
    const aligned=stillAlignment(frame,photo,corners,null,null,paper);
    if(!aligned) return null;
    const ext=blob.type==='image/jpeg'?'jpg':blob.type.split('/')[1];
    return {file:new File([blob],'road-ready-document.'+ext,{type:blob.type}),width:photo.naturalWidth,height:photo.naturalHeight,corners:aligned};
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if(url)URL.revokeObjectURL(url);
  }
}

// Give autofocus one more exposure without opening another capture session.
// The deadline starts at the shutter, including any failed native attempt.
export async function sharperVideoExposure(video,frame,corners,deadline,isCurrent,burst=null) {
  const waitMs=Math.min(48,deadline-performance.now()-25);
  if(!(waitMs>0) || !isCurrent() || corners?.length!==4 ||
    typeof video.requestVideoFrameCallback!=='function') return null;
  let resume=false;
  try {
    const fresh=await new Promise(resolve=>{
      let callback;
      const timer=setTimeout(()=>{video.cancelVideoFrameCallback?.(callback);resolve(false);},waitMs);
      callback=video.requestVideoFrameCallback((_,info)=>{
        clearTimeout(timer);
        const time=info?.mediaTime;
        if(burst && Number.isFinite(time)) {
          if(time<=burst.time) return resolve(false);
          burst.time=time;
        }
        resolve(true);
      });
    });
    if(!fresh || !isCurrent() || performance.now()>=deadline ||
      Math.abs((video.videoWidth/video.videoHeight)/(frame.width/frame.height)-1)>.005) return null;
    // Pause presentation, not the camera track. All small reads and the
    // eventual full-resolution draw now refer to one frozen exposure.
    if(typeof video.pause==='function' && !video.paused) {
      video.pause();
      resume=true;
    }
    const aligned=stillAlignment(frame,video,corners,deadline,burst);
    if(!aligned || !isCurrent() || performance.now()>deadline) return null;
    frame.getContext('2d',{alpha:false}).drawImage(video,0,0,frame.width,frame.height);
    return aligned;
  } catch { return null; }
  finally {
    if(resume && isCurrent()) {
      try {video.play()?.catch(()=>{});} catch { /* Camera teardown has already started. */ }
    }
  }

}

// Assisted MyLoad auto only. Keep the shutter if no later, aligned exposure
// shows clearer text. No extra full-size images are retained on the phone.
export async function selectPaperExposure(video,frame,corners,deadline,isCurrent) {
  if(typeof video.requestVideoFrameCallback!=='function' || corners?.length!==4) return null;
  const stream=video.srcObject;
  const active=()=>isCurrent() && stream===video.srcObject;
  const burst={time:-Infinity};
  let winner=null;
  for(let n=0;n<3 && active() && performance.now()+25<deadline;n++) {
    const selected=await sharperVideoExposure(video,frame,corners,deadline,active,burst);
    if(selected) winner=selected;
  }
  return active()?winner:null;
}
