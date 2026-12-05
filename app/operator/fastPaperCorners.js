// Preview only needs a small luminance plane. Sample four pixels per cell so
// fine print and camera noise don't turn into spurious exterior components.
import {paperComponent, enclosingRectangle} from '../../scripts/scanner-paper/outerSheet.js';
import {isPaperQuad} from '../../scripts/scanner-paper/paperQuality.js';

function percentile(hist, count, fraction) {
  let remaining = Math.ceil(count * fraction);
  for (let i=0; i<hist.length; i++) {
    remaining -= hist[i];
    if (remaining <= 0) return i;
  }
  return 255;
}

function samplePlane(image, w, h) {
  const light = new Uint8Array(w*h), inner = new Uint32Array(256), border = new Uint32Array(256);
  let innerCount=0, borderCount=0;
  const sx=image.width/w, sy=image.height/h;
  const {data}=image;
  const luma4=i=>data[i]+2*data[i+1]+data[i+2];
  for (let y=0; y<h; y++) {
    const y1=Math.floor((y+.25)*sy)*image.width, y2=Math.floor((y+.75)*sy)*image.width;
    for (let x=0; x<w; x++) {
      const x1=Math.floor((x+.25)*sx), x2=Math.floor((x+.75)*sx);
      const sum=luma4(4*(y1+x1))+luma4(4*(y1+x2))+luma4(4*(y2+x1))+luma4(4*(y2+x2));
      const value=light[y*w+x]=sum>>4;
      if (x<2||x>=w-2||y<2||y>=h-2) {border[value]++;borderCount++;}
      if (x>w*.25&&x<w*.75&&y>h*.25&&y<h*.75) {inner[value]++;innerCount++;}
    }
  }
  const paper=percentile(inner,innerCount,.65), background=percentile(border,borderCount,.45);
  if (paper<80 || paper-background<48) return null;
  return {light, threshold:background+.42*(paper-background)};
}

// Fit nearly straight exterior sides, allowing for a slightly bowed sheet.
// Four extent lines intersect into the perspective quad exported to the PDF.
function outerLines(points, quad, w, h) {
  const scale=Math.min(w,h);
  const lines=quad.map((p,i)=>{
    const q=quad[(i+1)%4], length=Math.hypot(q.x-p.x,q.y-p.y);
    const nx=(p.y-q.y)/length, ny=(q.x-p.x)/length;
    let edge=nx*p.x+ny*p.y;
    const first=edge;
    for (const v of points) edge=Math.min(edge,nx*v.x+ny*v.y);
    // Leave the 2% export padding to the shared review geometry; allow a
    // curled paper edge to move a support line by one additional sample.
    return {nx,ny,edge:Math.max(first-1,edge)-.35,extent:first-edge};
  });
  if(lines.some(line=>line.extent>.05*scale)) return null;
  const out=lines.map((a,i)=>{
    const b=lines[(i+3)%4], d=a.nx*b.ny-a.ny*b.nx;
    return {x:(a.edge*b.ny-a.ny*b.edge)/d,y:(a.nx*b.edge-a.edge*b.nx)/d};
  });
  if(out.some(p=>p.x < -2 || p.y < -2 || p.x > w+1 || p.y > h+1)) return null;
  return out.map(p=>({x:Math.min(1,Math.max(0,(p.x+.5)/w)), y:Math.min(1,Math.max(0,(p.y+.5)/h))}));
}

// All four sides must have a darker surface outside. Ignore printed boxes and
// blank bright rectangles by also requiring short, distributed interior strokes.
function formEvidence(corners,light,w,h,threshold) {
  const unit=Math.min(w,h);
  function read(x,y) {
    x=Math.round(x); y=Math.round(y);
    return x<0||x>=w||y<0||y>=h ? NaN : light[y*w+x];
  }
  const lines=corners.map((p,i)=>{
    const a={x:p.x*(w-1),y:p.y*(h-1)}, b=corners[(i+1)%4];
    const dx=b.x*(w-1)-a.x,dy=b.y*(h-1)-a.y,len=Math.hypot(dx,dy);
    return {...a,dx,dy,nx:-dy/len,ny:dx/len};
  });
  for (const side of lines) {
    let checked=0,good=0;
    for (let k=1;k<20;k++) {
      const x=side.x+side.dx*k/20,y=side.y+side.dy*k/20;
      const at=d=>read(x+side.nx*d*unit,y+side.ny*d*unit);
      const outside=[at(-.018),at(-.045),at(-.075)].filter(Number.isFinite);
      if (!outside.length) continue;
      checked++;
      const surrounding=Math.max(...outside), interior=Math.max(at(.025),at(.05));
      if (surrounding<threshold && interior>threshold && interior-surrounding>=35) good++;
    }
    if (checked<6||good<.68*checked) return false;
  }
  let printed=0, cells=0, occupied=new Uint8Array(16), scanned=0;
  for(let y=4;y<h-4;y+=2)for(let x=4;x<w-4;x++){
    if(lines.some(s=>(x-s.x)*s.nx+(y-s.y)*s.ny<4)) continue;
    scanned++;
    const i=y*w+x;
    if(light[i]+17<Math.min(light[i-3*w],light[i+3*w]) &&
      light[i]+15<Math.max(light[i-2],light[i+2])) {
      printed++;
      const cell=4*Math.floor(y*4/h)+Math.floor(x*4/w);
      if(!occupied[cell]){occupied[cell]=1;cells++;}
    }
  }
  return cells>=4 && printed>=12 && printed/scanned<.22;
}

export function fastPaperCorners(image) {
  if (!image?.data || image.width<60 || image.height<60 || image.data.length!==image.width*image.height*4) return null;
  const scale=Math.min(1,192/Math.max(image.width,image.height));
  const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
  if(Math.min(w,h)<44) return null;
  const sample=samplePlane(image,w,h);
  if(!sample) return null;
  const mask=sample.light.map(value=>value>sample.threshold?1:0);
  const region=paperComponent(mask,w,h);
  if(!region) return null;
  const box=enclosingRectangle(region.points);
  if(!box || region.count<box.area*.73 || box.area>w*h*.98) return null;
  const ordered=[[1,1],[-1,1],[-1,-1],[1,-1]].map(([dx,dy])=>
    region.points.reduce((a,b)=>dx*b.x+dy*b.y<dx*a.x+dy*a.y?b:a));
  if(new Set(ordered).size!==4) return null;
  const corners=outerLines(region.points,ordered,w,h);
  if(!corners || !isPaperQuad(corners,image.width,image.height) ||
     !formEvidence(corners,sample.light,w,h,sample.threshold)) return null;
  return corners;
}
