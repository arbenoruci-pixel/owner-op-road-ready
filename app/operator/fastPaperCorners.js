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
  return {light, background, paper};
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

// Refine each hull side with measured light-to-dark transitions along the edge.
// A partly visible corner can then be recovered by intersecting its two sides.
function fitSides(outline, light, w, h) {
  const unit = Math.min(w,h), radius = Math.ceil(.075 * unit);
  const read = (x,y) => {
    x = Math.round(x); y = Math.round(y);
    return x>=0 && x<w && y>=0 && y<h ? light[y*w+x] : NaN;
  };
  const sides = outline.map((p,i) => {
    const q = outline[(i+1)%4], dx=q.x-p.x, dy=q.y-p.y, length=Math.hypot(dx,dy);
    const nx=-dy/length, ny=dx/length, observations=[];
    for (let step=2; step<=22; step++) {
      const t=step/24, x=p.x+t*dx, y=p.y+t*dy;
      const at=d=>read(x+d*nx,y+d*ny);
      let best=24, offset;
      for(let d=-radius; d<=radius; d++) {
        const contrast=(at(d+1)+at(d+2)-at(d-1)-at(d-2))/2-1.5*Math.abs(d);
        if(contrast>best){best=contrast;offset=d;}
      }
      if(offset!==undefined) observations.push({t,offset});
    }
    if(observations.length<10) return null;
    // A median pair slope resists cable crossings and curled paper tips.
    const slopes=[];
    for(const a of observations) for(const b of observations) if(b.t-a.t>.25) {
      slopes.push((b.offset-a.offset)/(b.t-a.t));
    }
    if(!slopes.length) return null;
    slopes.sort((a,b)=>a-b);
    const slope=slopes[slopes.length>>1];
    const offsets=observations.map(o=>o.offset-o.t*slope).sort((a,b)=>a-b);
    const intercept=offsets[Math.floor(offsets.length*.25)]-.3;
    const sx=dx+slope*nx, sy=dy+slope*ny, len=Math.hypot(sx,sy);
    const normalX=-sy/len, normalY=sx/len;
    return {nx:normalX,ny:normalY,c:normalX*(p.x+intercept*nx)+normalY*(p.y+intercept*ny)};
  });
  if(sides.some(s=>!s))return null;
  return sides.map((a,i)=>{
    const b=sides[(i+3)%4], det=a.nx*b.ny-a.ny*b.nx;
    return {x:(a.c*b.ny-a.ny*b.c)/det,y:(a.nx*b.c-a.c*b.nx)/det};
  });
}

function orient(points,w,h) {
  // At a diagonal the global x+y extrema may identify the same tip twice.
  // Use a complete perimeter and pick its upper, right-facing edge. For a
  // near-diamond portrait sheet the shorter edge is the top of the form.
  const edges=points.map((p,i)=>{
    const q=points[(i+1)%4], dx=(q.x-p.x)*w,dy=(q.y-p.y)*h;
    const length=Math.hypot(dx,dy);
    return {dx,length,horizontal:Math.abs(dx)/length};
  });
  const horizontal=(i)=>(edges[i].horizontal+edges[i+2].horizontal)/2;
  let pair=horizontal(0)>=horizontal(1)?0:1;
  if(Math.abs(horizontal(0)-horizontal(1))<.25) {
    const a=edges[0].length+edges[2].length, b=edges[1].length+edges[3].length;
    if(Math.min(a,b)<.86*Math.max(a,b)) pair=a<b?0:1;
  }
  const first=edges[pair].dx>=0?pair:pair+2;
  return points.slice(first).concat(points.slice(0,first));
}

function findAtThreshold(sample,threshold,w,h,image) {
  const mask=sample.light.map(value=>value>threshold?1:0);
  const region=paperComponent(mask,w,h);
  if(!region) return null;
  const box=enclosingRectangle(region.points);
  if(!box || region.count<box.area*.73 || box.area>w*h*.98) return null;
  const measured=fitSides(box.outline,sample.light,w,h);
  if(!measured) return null;
  // A bowed edge can intersect its neighbor beyond the visible tip. Where
  // both sides are in frame, prefer their actual exterior support locally.
  const tips=measured.map((p,i)=>{
    if(p.x<1 || p.x>w-2 || p.y<1 || p.y>h-2) return p;
    const a=measured[(i+3)%4], b=measured[(i+1)%4];
    const la=Math.hypot(a.x-p.x,a.y-p.y),lb=Math.hypot(b.x-p.x,b.y-p.y);
    const ux=(p.x-a.x)/la+(p.x-b.x)/lb,uy=(p.y-a.y)/la+(p.y-b.y)/lb;
    let best=null,score=-Infinity;
    for(const q of region.points) {
      const dx=q.x-p.x,dy=q.y-p.y;
      if(dx*dx+dy*dy>(.06*Math.min(w,h))**2) continue;
      const projection=ux*dx+uy*dy;
      if(projection>score){score=projection;best=q;}
    }
    return best || p;
  });
  const raw=tips.map(p=>({x:(p.x+.5)/w,y:(p.y+.5)/h}));
  const clippedTips=measured.filter(p=>p.x<1 || p.y<1 || p.x>w-2 || p.y>h-2);
  const margin=.065*Math.min(w,h);
  if(clippedTips.length>1 || measured.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||
    p.x<-margin||p.y<-margin||p.x>w-1+margin||p.y>h-1+margin)) return null;
  const bounded=raw.map(p=>({x:Math.max(0,Math.min(1,p.x)), y:Math.max(0,Math.min(1,p.y))}));
  if(!isPaperQuad(bounded,image.width,image.height) || !formEvidence(raw,sample.light,w,h,threshold)) return null;
  return {corners:orient(bounded,w,h),clipped:clippedTips.length>0};
}

export function findPaperContour(image) {
  if (!image?.data || image.width<60 || image.height<60 || image.data.length!==image.width*image.height*4) return null;
  const scale=Math.min(1,192/Math.max(image.width,image.height));
  const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
  if(Math.min(w,h)<44) return null;
  const sample=samplePlane(image,w,h);
  if(!sample) return null;
  // A lighter segmentation breaks faint connections with cables and shadows.
  // Every candidate must still exhibit four physical edges and interior print.
  for(const fraction of [.42,.73,.88]) {
    const threshold=sample.background+fraction*(sample.paper-sample.background);
    const candidate=findAtThreshold(sample,threshold,w,h,image);
    if(candidate)return candidate;
  }
  return null;
}

export function fastPaperCorners(image) {
  const candidate=findPaperContour(image);
  return candidate && !candidate.clipped ? candidate.corners : null;
}
