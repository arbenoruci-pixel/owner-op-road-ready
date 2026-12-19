// Preview only needs a small luminance plane. Sample four pixels per cell so
// fine print and camera noise don't turn into spurious exterior components.
import {paperComponent, enclosingRectangle} from '../../scripts/scanner-paper/outerSheet.js';
import {isLongReceipt, isPaperQuad} from '../../scripts/scanner-paper/paperQuality.js';

function percentile(hist, count, fraction) {
  let remaining = Math.ceil(count * fraction);
  for (let i=0; i<hist.length; i++) {
    remaining -= hist[i];
    if (remaining <= 0) return i;
  }
  return 255;
}

function samplePlane(image, w, h, allowReceipt) {
  const light = new Uint8Array(w*h), inner = new Uint32Array(256), border = new Uint32Array(256);
  let innerCount=0, borderCount=0, rough=0;
  const sx=image.width/w, sy=image.height/h;
  const {data}=image;
  const luma4=i=>data[i]+2*data[i+1]+data[i+2];
  for (let y=0; y<h; y++) {
    const y1=Math.floor((y+.25)*sy)*image.width, y2=Math.floor((y+.75)*sy)*image.width;
    for (let x=0; x<w; x++) {
      const x1=Math.floor((x+.25)*sx), x2=Math.floor((x+.75)*sx);
      const sum=luma4(4*(y1+x1))+luma4(4*(y1+x2))+luma4(4*(y2+x1))+luma4(4*(y2+x2));
      const value=light[y*w+x]=sum>>4;
      if (x<2||x>=w-2||y<2||y>=h-2) {
        border[value]++;borderCount++;
        if(x && y && (Math.abs(light[y*w+x-1]-value)>12 || Math.abs(light[(y-1)*w+x]-value)>12)) rough++;
      }
      if (x>w*.25&&x<w*.75&&y>h*.25&&y<h*.75) {inner[value]++;innerCount++;}
    }
  }
  const paper=percentile(inner,innerCount,allowReceipt ? .85 : .65), background=percentile(border,borderCount,.45);
  if (paper<80) return null;
  return {light,background,paper,textured:rough>borderCount*.25};
}

// Average the geometry plane only. Fibres sticking out of a dark surround can
// otherwise move a corner several pixels or bridge the paper to the background.
// The unfiltered exposure still decides whether there is printed text.
function smoothOutline(values,w) {
  const out=values.slice();
  for(let row=w;row<values.length-w;row+=w)for(let i=row+1;i<row+w-1;i++) {
    out[i]=(4*values[i]+2*(values[i-1]+values[i+1]+values[i-w]+values[i+w])+
      values[i-w-1]+values[i-w+1]+values[i+w-1]+values[i+w+1]+8)>>4;
  }
  return out;
}

// White paper can have the same luminance as a cream-colored tabletop.
// Use the strongest measured color difference between the central paper and
// the rim to locate edges. Confirm the print separately on real luminance.
function paperColorPlane(image,w,h,ink,allowReceipt,level) {
  const count=w*h;
  const redBlue=new Int16Array(count), greenCast=new Int16Array(count);
  const histograms=()=>[new Uint32Array(511),new Uint32Array(1021)];
  const center=histograms(),rim=histograms(),litRim=histograms();
  let centerCount=0,rimCount=0,litCount=0;
  const inset=allowReceipt ? .40 : .25;
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const pos=y*w+x;
    const i=4*(Math.floor((y+.5)*image.height/h)*image.width+Math.floor((x+.5)*image.width/w));
    const r=image.data[i],g=image.data[i+1],b=image.data[i+2];
    redBlue[pos]=r-b; greenCast[pos]=2*g-r-b;
    const target=x<2||x>=w-2||y<2||y>=h-2 ? rim :
      (x>w*inset&&x<w*(1-inset)&&y>h*inset&&y<h*(1-inset) ? center : null);
    if (target) {
      target[0][redBlue[pos]+255]++;
      target[1][greenCast[pos]+510]++;
      if (target===rim) {
        rimCount++;
        if(!allowReceipt && ink[pos]>level*.65) {
          litCount++;
          litRim[0][redBlue[pos]+255]++;
          litRim[1][greenCast[pos]+510]++;
        }
      } else centerCount++;
    }
  }
  const paper=center.map(hist=>percentile(hist,centerCount,.5));
  const outside=rim.map(hist=>percentile(hist,rimCount,.5));
  const differences=[paper[0]-outside[0],paper[1]-outside[1]];
  const channel=Math.abs(differences[1])>Math.abs(differences[0])?1:0;
  // A sheet can straddle a cream desk and a dark floor. The overall rim
  // median can look just like the page. Measure both chroma channels on
  // the lit part, and use luminance to exclude the darker surround.
  if(!allowReceipt && litCount>=rimCount*.10 && litCount<rimCount*.95) {
    const dr=percentile(litRim[0],litCount,.5)-paper[0];
    const dg=percentile(litRim[1],litCount,.5)-paper[1];
    const separation=dr*dr+dg*dg;
    // Use this fallback for weak but measurable separation only. Broad
    // color changes are handled by the original dominant channel below.
    if(separation>=25 && separation<=320) {
      const light=new Uint8Array(count);
      for(let i=0;i<count;i++){
        const projected=((redBlue[i]+255-paper[0])*dr+(greenCast[i]+510-paper[1])*dg)/separation;
        // 0 is the central paper tone and 1 is the illuminated surface.
        light[i]=ink[i]<level*.7 ? 0 : Math.min(255,Math.max(0,128+222*(.7-projected)));
      }
      return {light:smoothOutline(light,w),ink,background:30,paper:210,mixedSurface:true};
    }
  }
  if(Math.abs(differences[channel])<8) return null;
  const values=channel===0?redBlue:greenCast;
  const light=Uint8Array.from(values,v=>Math.max(0,Math.min(255,30+180*(v+(channel===0?255:510)-outside[channel])/differences[channel])));
  return {light, ink, background:30, paper:210};
}

// All four sides must have a darker surface outside. Ignore printed boxes and
// blank bright rectangles by also requiring short, distributed interior strokes.
function formEvidence(corners,light,w,h,threshold,ink=light,receipt=false) {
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
  let clearSides=0;
  for (const side of lines) {
    let checked=0,good=0,wide=0;
    for (let k=1;k<20;k++) {
      const x=side.x+side.dx*k/20,y=side.y+side.dy*k/20;
      const at=d=>read(x+side.nx*d*unit,y+side.ny*d*unit);
      // A neighboring page can begin just beyond the strip of exposed floor.
      const outside=[at(-.018),at(-.038)].filter(Number.isFinite);
      if (!outside.length) continue;
      checked++;
      const surrounding=Math.max(...outside), interior=Math.max(at(.025),at(.05));
      if (surrounding<threshold && interior>threshold && interior-surrounding>=35) {
        good++;
        const further=at(-.075);
        if (!Number.isFinite(further) || further<threshold) wide++;
      }
    }
    if (checked<6||good<.68*checked) return false;
    if (wide>=.68*checked) clearSides++;
  }
  if(clearSides<2) return false;
  let printed=0, cells=0, occupied=new Uint8Array(16), scanned=0;
  for(let y=4;y<h-4;y+=2)for(let x=4;x<w-4;x++){
    if(lines.some(s=>(x-s.x)*s.nx+(y-s.y)*s.ny<4)) continue;
    scanned++;
    const i=y*w+x;
    if(ink[i]+17<Math.min(ink[i-3*w],ink[i+3*w]) &&
      ink[i]+15<Math.max(ink[i-2],ink[i+2])) {
      printed++;
      const cell=4*Math.floor(y*4/h)+Math.floor(x*4/w);
      if(!occupied[cell]){occupied[cell]=1;cells++;}
    }
  }
  // A narrow receipt can have lines of print nearly edge-to-edge.
  return cells>=4 && printed>=12 && printed/scanned<(receipt ? .30 : .22);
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

function findAtThreshold(sample,threshold,w,h,image,allowReceipt) {
  const mask=sample.light.map(value=>value>threshold?1:0);
  const region=paperComponent(mask,w,h,allowReceipt ? .075 : .25);
  if(!region) return null;
  const box=enclosingRectangle(region.points);
  if(!box || region.count<box.area*.73 || box.area>w*h*.98) return null;
  const measured=fitSides(box.outline,sample.light,w,h);
  if(!measured) return null;
  // A bowed edge can intersect its neighbor beyond the visible tip. Where
  // both sides are in frame, prefer their actual exterior support locally.
  const tips=measured.map((p,i)=>{
    // Color boundaries in a pale scene are noisier at the very tips. Trust
    // the intersections of their supported sides instead of a stray hull pixel.
    if(sample.ink) return p;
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
  const pageSize=isPaperQuad(bounded,image.width,image.height);
  const receipt=allowReceipt && isLongReceipt(bounded,image.width,image.height);
  if ((!pageSize && !receipt) || !formEvidence(raw,sample.light,w,h,threshold,sample.ink,receipt)) return null;
  return {corners:orient(bounded,w,h),clipped:clippedTips.length>0,...(!pageSize && {narrowReceipt:true})};
}

export function findPaperContour(image, liveCorners) {
  return measureContour(image, liveCorners, false);
}

export function findDocumentContour(image, liveCorners) {
  // Retain the proven full-sheet measurement, including pale desktop JPEGs.
  // A thermal receipt needs a smaller minimum foreground area.
  return findPaperContour(image, liveCorners) || measureContour(image, liveCorners, true);
}

function measureContour(image, liveCorners, allowReceipt) {
  if (!image?.data || image.width<60 || image.height<60 || image.data.length!==image.width*image.height*4) return null;
  const scale=Math.min(1,192/Math.max(image.width,image.height));
  const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
  if(Math.min(w,h)<44) return null;
  const sample=samplePlane(image,w,h,allowReceipt);
  if(!sample) return null;
  if(sample.paper-sample.background>=48) {
    const measured=measureSample(sample,w,h,image,liveCorners,allowReceipt);
    if(measured) return measured;
  }
  // Bright folds in colored fabric can connect to shaded paper even when the
  // overall luminance contrast is strong. Try the existing color separation
  // only after that reading fails; retain the same physical-edge/print checks.
  const color=paperColorPlane(image,w,h,sample.light,allowReceipt,sample.paper);
  if(!color)return null;
  const result=measureSample(color,w,h,image,liveCorners,allowReceipt);
  return result && color.mixedSurface ? {...result,mixedSurface:true} : result;
}

function measureSample(sample,w,h,image,liveCorners,allowReceipt) {
  // A lighter segmentation breaks faint connections with cables and shadows.
  // Every candidate must still exhibit four physical edges and interior print.
  for(const fraction of [.42,.73,.88]) {
    const threshold=sample.background+fraction*(sample.paper-sample.background);
    const candidate=findAtThreshold(sample,threshold,w,h,image,allowReceipt);
    if(candidate)return candidate;
    // Keep the unfiltered low-threshold outline when it already fits.
    // On busy backgrounds, try the fibre-resistant mask before raising
    // the threshold further, which can erase the dim side of a form.
    if(fraction===.42 && sample.textured && !allowReceipt) {
      const filtered={light:smoothOutline(sample.light,w),ink:sample.light};
      const middle=sample.background+.56*(sample.paper-sample.background);
      const outline=findAtThreshold(filtered,middle,w,h,image,false);
      if(outline)return outline;
    }
  }
  // Chroma subsampling in a JPEG can connect pale paper and desk in the
  // segmentation mask. Use the live outline as a search window and refit
  // all four physical sides on the saved pixels. The caller also checks
  // agreement with the live view before replacing any of the original.
  if (sample.ink && (isPaperQuad(liveCorners,image.width,image.height) ||
      allowReceipt && isLongReceipt(liveCorners,image.width,image.height))) {
    const hint=liveCorners.map(p=>({x:p.x*w-.5,y:p.y*h-.5}));
    const sides=fitSides(hint,sample.light,w,h);
    if (sides && sides.every((p,i)=>Math.hypot(p.x-hint[i].x,p.y-hint[i].y)<.035*Math.min(w,h) &&
        p.x>=1 && p.x<w-2 && p.y>=1 && p.y<h-2)) {
      const corners=sides.map(p=>({x:(p.x+.5)/w,y:(p.y+.5)/h}));
      const threshold=sample.background+.42*(sample.paper-sample.background);
      const pageSize=isPaperQuad(corners,image.width,image.height);
      const receipt=allowReceipt && isLongReceipt(corners,image.width,image.height);
      if ((pageSize || receipt) && formEvidence(corners,sample.light,w,h,threshold,sample.ink,receipt)) {
        return {corners,clipped:false,...(!pageSize && {narrowReceipt:true})};
      }
    }
  }
  return null;
}

export function fastPaperCorners(image) {
  const candidate=findPaperContour(image);
  return candidate && !candidate.clipped ? candidate.corners : null;
}

// Two adjacent sheets can resemble a single wide form to the corner model.
// Look for separate, similarly sized bright surfaces with exposed background
// between them. A narrow sliver of the next sheet is fine during close-ups.
export function hasMultipleSheets(image, includeReceipts = false) {
  if (!image?.data || Math.min(image.width,image.height)<60) return false;
  const scale=112/Math.max(image.width,image.height);
  const w=Math.round(image.width*scale), h=Math.round(image.height*scale);
  if (Math.min(w,h)<32) return false;
  const light=new Uint8Array(w*h), hist=new Uint32Array(256);
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const i=4*(Math.floor((y+.5)*image.height/h)*image.width+Math.floor((x+.5)*image.width/w));
    const value=(image.data[i]+2*image.data[i+1]+image.data[i+2])>>2;
    light[y*w+x]=value;
    hist[value]++;
  }
  const floor=percentile(hist,light.length,.18), paper=percentile(hist,light.length,.88);
  if (paper-floor<48 || paper<110) return false;
  const threshold=floor+.60*(paper-floor);
  // Isolated bright carpet fibers can bridge the gap between two pages.
  const mask=new Uint8Array(w*h);
  for(let y=1; y<h-1; y++) for(let x=1; x<w-1; x++) {
    const i=y*w+x;
    if(Math.min(light[i],light[i-1],light[i+1],light[i-w],light[i+w])>threshold) mask[i]=1;
  }
  const queue=new Int32Array(mask.length), sheets=[];
  for (let start=0; start<mask.length; start++) {
    if (!mask[start]) continue;
    let left=w,right=0,top=h,bottom=0,head=0,count=1;
    mask[start]=0;queue[0]=start;
    while(head<count) {
      const i=queue[head++],x=i%w,y=Math.floor(i/w);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      for (const n of [x>0?i-1:-1,x+1<w?i+1:-1,i-w,i+w]) {
        if(n>=0 && n<mask.length && mask[n]) {mask[n]=0;queue[count++]=n;}
      }
    }
    const width=right-left+1,height=bottom-top+1;
    const long=Math.max(width,height), short=Math.min(width,height);
    const fullReceipt=includeReceipts && long>=.55*Math.min(w,h) && short>=.11*Math.min(w,h);
    if (count<.04*mask.length || count>.48*mask.length || count<.58*width*height ||
        short<.54*long && !fullReceipt) continue;
    for (const other of sheets) {
      if (Math.min(count,other.count)<.55*Math.max(count,other.count)) continue;
      const xOverlap=Math.min(right,other.right)-Math.max(left,other.left);
      const yOverlap=Math.min(bottom,other.bottom)-Math.max(top,other.top);
      const adjacent=(xOverlap<=1 && yOverlap>.65*Math.min(height,other.height)) ||
        (yOverlap<=1 && xOverlap>.65*Math.min(width,other.width));
      if (!adjacent) continue;
      // Sample the gap at several heights/widths. A line of dark ink inside
      // one sheet has a different tone from the surrounding surface.
      const horizontal=xOverlap<=1;
      let exposed=0;
      for(let k=1;k<=7;k++) {
        const t=k/8;
        const x=horizontal?(Math.min(right,other.right)+Math.max(left,other.left))/2:Math.max(left,other.left)+xOverlap*t;
        const y=horizontal?Math.max(top,other.top)+yOverlap*t:(Math.min(bottom,other.bottom)+Math.max(top,other.top))/2;
        const i=Math.round(y)*w+Math.round(x), stride=horizontal?1:w;
        // A slightly tilted gap drifts sideways from the bounding-box center.
        if ([light[i-stride],light[i],light[i+stride]].some(value =>
            value<threshold && Math.abs(value-floor)<45)) exposed++;
      }
      if(exposed>=4) return true;
    }
    sheets.push({left,right,top,bottom,width,height,count});
  }
  return false;
}
