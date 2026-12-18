import {cleanPaperMargins} from './paperMargins.js';
import {cleanupDocumentPaper} from '../../scripts/scanner-paper/paperQuality.js';

// Compare short and wide gradients at native scale BEFORE changing the ink.
// A page with vertical camera shake can still have a perfectly sharp barcode.
// Ignore the perimeter, blank tiles, and single straight rules.
function printDetail({width:w,height:h,data}) {
  const radius=Math.max(2,Math.min(5,Math.round(Math.min(w,h)/620)));
  const cells=[];
  const step=Math.max(1,Math.floor(Math.sqrt(w*h/1000000)));
  for(let row=0;row<12;row++)for(let col=0;col<9;col++){
    const left=Math.max(radius,Math.floor((col+.15)*w/9)),right=Math.min(w-radius,Math.floor((col+.85)*w/9));
    const top=Math.max(radius,Math.floor((row+.15)*h/12)),bottom=Math.min(h-radius,Math.floor((row+.85)*h/12));
    let xx=0,yy=0,wideX=0,wideY=0,count=0;
    for(let y=top;y<bottom;y+=step)for(let x=left;x<right;x+=step){
      const i=4*(y*w+x)+1;
      const u=data[i+4*radius]-data[i-4*radius], v=data[i+4*w*radius]-data[i-4*w*radius];
      if(Math.max(Math.abs(u),Math.abs(v))<35) continue;
      const dx=data[i+4]-data[i-4],dy=data[i+4*w]-data[i-4*w];
      xx+=dx*dx;yy+=dy*dy;wideX+=u*u;wideY+=v*v;count++;
    }
    if(count<Math.max(40,(right-left)*(bottom-top)/step/step*.025) ||
       Math.min(wideX,wideY)<.12*Math.max(wideX,wideY)) continue;
    cells.push([Math.sqrt(xx/wideX),Math.sqrt(yy/wideY),Math.sqrt((xx+yy)/count)]);
  }
  if(cells.length<5) return {soft:false,contrast:0};
  const median=k=>cells.map(row=>row[k]).sort((a,b)=>a-b)[Math.floor(cells.length/2)];
  const x=median(0),y=median(1),contrast=median(2);
  const limit=.43*Math.sqrt(4/radius);
  const soft=contrast<64 && (Math.max(x,y)<limit || Math.min(x,y)<limit && Math.min(x,y)<.79*Math.max(x,y));
  return {soft,contrast};
}

// Increase legibility without replacing characters. Local background correction
// runs first. A continuous tone curve keeps greys, pen colors and barcode gaps.
export function finishDocumentPaper(image,{confirmed=true}={}) {
  const {soft,contrast}=printDetail(image);
  if(!confirmed) return {image,soft};
  const out=cleanupDocumentPaper(cleanPaperMargins(image),{interpolateGains:true});
  const {data,width:w,height:h}=out;
  if(!contrast||contrast>98) return {image:out,soft};
  const strength=Math.min(1,(98-contrast)/38);
  const stride=w*4;
  const d=Math.max(1,Math.min(4,Math.round(Math.min(w,h)/850)));
  // Only keep the previous d rows. Never make another page-sized buffer.
  const prev=Array.from({length:d},()=>new Uint8Array(stride));
  let row=new Uint8Array(stride);
  const curve=Uint8ClampedArray.from({length:256},(_,v)=>{
    const t=v/255;
    return v+strength*(255*t*t-v);
  });
  for(let y=0;y<h;y++){
    const start=y*stride,above=prev[y%d],below=Math.min(y+d,h-1)*stride;
    row.set(data.subarray(start,start+stride));
    for(let j=0;j<stride;j+=4){
      const i=start+j;
      const r=row[j],g=row[j+1],b=row[j+2];
      const value=(r+2*g+b)>>2;
      const spread=Math.max(r,g,b)-Math.min(r,g,b);
      // Compress near-white sensor noise gently without binarizing faint marks.
      if(value>=222 && spread<=15) {
        const lift=Math.round((255-value)*(value-222)/39);
        data[i]=r+lift;data[i+1]=g+lift;data[i+2]=b+lift;
        continue;
      }
      if(value>248)continue;
      const mean=((y<d?g:above[j+1])+data[below+j+1]+row[Math.max(0,j-4*d)+1]+row[Math.min(stride-4,j+4*d)+1])*.25;
      const detail=Math.min(0,g-mean+4);
      const boost=Math.min(1,Math.max(0,(224-value)/53));
      const change=(curve[value]-value+Math.max(-27,detail*.40)*strength)*boost;
      if(spread>20){
        // Increase colored ink density toward the original hue, keeping the
        // brightest channel so blue signatures never turn into black toner.
        const gain=1+Math.min(.55,-change/(255-value));
        data[i]=255-(255-r)*gain;
        data[i+1]=255-(255-g)*gain;
        data[i+2]=255-(255-b)*gain;
      } else {
        data[i]=r+change;data[i+1]=g+change;data[i+2]=b+change;
      }
    }
    prev[y%d]=row;row=above;
  }
  return {image:out,soft};
}
