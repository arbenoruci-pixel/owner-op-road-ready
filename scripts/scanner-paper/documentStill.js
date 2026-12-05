// Compare edge direction and strength at the same scale. A higher-resolution
// still can use a different lens, orientation, focus or field of view.
function matchingDetail(frame, photo, roi) {
  const {width:w, height:h} = frame;
  const a = frame.data, b = photo.data;
  const light = (data, pixel) => (data[pixel] + 2*data[pixel+1] + data[pixel+2]) / 4;
  let common = 0, originalEnergy = 0, stillEnergy = 0, samples = 0;
  for (let y = roi.y0; y < roi.y1; y++) for (let x = roi.x0; x < roi.x1; x++) {
    const i = 4*(y*w+x);
    const ax = light(a,i+4)-light(a,i-4), ay = light(a,i+4*w)-light(a,i-4*w);
    const bx = light(b,i+4)-light(b,i-4), by = light(b,i+4*w)-light(b,i-4*w);
    common += ax*bx+ay*by;
    originalEnergy += ax*ax+ay*ay;
    stillEnergy += bx*bx+by*by;
    samples++;
  }
  return originalEnergy > 24*samples && stillEnergy >= .90*originalEnergy &&
    common >= .84*Math.sqrt(originalEnergy*stillEnergy);
}

export function verifiedDocumentStill(frame, photo, corners) {
  const width = photo.naturalWidth, height = photo.naturalHeight;
  if (!(width > frame.width*1.10 && height > frame.height*1.10) ||
      Math.abs((width/height)/(frame.width/frame.height)-1) > .012) return false;
  const scale = Math.min(1, 480/Math.max(frame.width,frame.height));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.round(frame.width*scale);
  const h = canvas.height = Math.round(frame.height*scale);
  try {
    const ctx = canvas.getContext('2d',{willReadFrequently:true,alpha:false});
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(frame,0,0,w,h);
    const sample = ctx.getImageData(0,0,w,h);
    ctx.drawImage(photo,0,0,w,h);
    const still = ctx.getImageData(0,0,w,h);
    // The interior shares the fine-print pattern only when the same
    // document is in view; the frame comparison also checks the perimeter.
    const xs=corners.map(p=>p.x*w), ys=corners.map(p=>p.y*h);
    const left=Math.min(...xs), top=Math.min(...ys), dx=Math.max(...xs)-left, dy=Math.max(...ys)-top;
    const roi={x0:Math.max(1,Math.round(left+.18*dx)),x1:Math.min(w-1,Math.round(left+.82*dx)),
      y0:Math.max(1,Math.round(top+.18*dy)),y1:Math.min(h-1,Math.round(top+.82*dy))};
    return matchingDetail(sample,still,roi) && matchingDetail(sample,still,{x0:1,x1:w-1,y0:1,y1:h-1});
  } finally {
    canvas.width=canvas.height=1;
  }
}

// Keep the synchronous shutter frame available until the still is verified.
// A browser without photo capture continues immediately with that frame.
export async function takeDocumentStill(track, frame, corners, isCurrent) {
  if (track?.readyState !== 'live' || typeof ImageCapture !== 'function' || !corners || !isCurrent()) return null;
  let url, timer;
  try {
    const camera = new ImageCapture(track);
    if (typeof camera.takePhoto !== 'function') return null;
    const deadline = new Promise((_,reject) => {
      timer=setTimeout(()=>reject(Error('Camera still timed out')),1500);
    });
    const blob = await Promise.race([camera.takePhoto(),deadline]);
    if (!isCurrent() || blob.type !== 'image/jpeg' || !blob.size || blob.size > 25*1024*1024) return null;
    url = URL.createObjectURL(blob);
    const photo = new Image();
    photo.src = url;
    await Promise.race([photo.decode(),deadline]);
    if (!isCurrent() || !verifiedDocumentStill(frame,photo,corners)) return null;
    return {file:new File([blob],'road-ready-document.jpg',{type:blob.type}),width:photo.naturalWidth,height:photo.naturalHeight};
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (url) URL.revokeObjectURL(url);
  }
}
