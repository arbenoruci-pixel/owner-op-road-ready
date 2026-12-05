// A fallback for light paperwork on a distinctly different-colored surface.
// The rectangle encloses the paper-colored component, including curled edges.
const clamp = (x, hi) => Math.max(0, Math.min(hi, x));
function quantile(samples, q) {
  samples.sort((a, b) => a - b);
  return samples[Math.floor((samples.length - 1) * q)];
}

function samplePaper(image, w, h) {
  const scaleX=image.width/w, scaleY=image.height/h;
  function sample(x,y) {
    let red=0, green=0, blue=0;
    for (const fy of [.25,.75]) for (const fx of [.25,.75]) {
      const i=(Math.floor((y+fy)*scaleY)*image.width+Math.floor((x+fx)*scaleX))*4;
      const alpha=image.data[i+3]/255, white=255*(1-alpha);
      red+=image.data[i]*alpha+white;
      green+=image.data[i+1]*alpha+white;
      blue+=image.data[i+2]*alpha+white;
    }
    const sum=Math.max(1,red+green+blue);
    return {r:red/sum,g:green/sum,light:(.213*red+.715*green+.072*blue)/4};
  }
  // Most close-ups and ordinary neutral desks can abstain after a few
  // hundred samples, before allocating or processing an entire color plane.
  const center=[];
  for (let y=Math.ceil(h/4);y<3*h/4;y+=8) {
    for (let x=Math.ceil(w/4);x<3*w/4;x+=8) center.push(sample(x,y));
  }
  const paperR=quantile(center.map(p=>p.r),.5), paperG=quantile(center.map(p=>p.g),.5);
  if (quantile(center.map(p=>p.light),.5)<85) return null;
  const error = p => {
    const dr=p.r-paperR, dg=p.g-paperG;
    return Math.sqrt(dr*dr+dg*dg+(dr+dg)*(dr+dg));
  };
  const perimeter=[];
  for(let inset=0;inset<3;inset++){
    for(let x=0;x<w;x+=5) perimeter.push(error(sample(x,inset)),error(sample(x,h-1-inset)));
    for(let y=0;y<h;y+=5) perimeter.push(error(sample(inset,y)),error(sample(w-1-inset,y)));
  }
  const spread=quantile(center.map(error),.85), separation=quantile(perimeter,.5);
  if (separation<Math.max(.10,3*spread)) return null;
  const threshold=Math.min(.07,Math.max(.035,3.5*spread));
  const distance=new Float32Array(w*h), light=new Float32Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x, pixel=sample(x,y);
    distance[i]=error(pixel);
    light[i]=pixel.light;
  }
  // Positive confidence means paper-like. Closing precedes thresholding.
  return {distance,light,threshold,paperR,paperG,confidence:distance.map(d=>threshold-d)};
}

// Flood the dominant foreground component. Row endpoints are enough to enclose
// every pixel; interior print and signatures never influence the hull directly.
export function paperComponent(mask, w, h, minimumArea = .25) {
  const queue=new Int32Array(w*h);
  let best=[], substantial=0;
  for (let start=0; start<mask.length; start++) {
    if (!mask[start]) continue;
    let head=0, tail=1; queue[0]=start; mask[start]=0;
    while (head<tail) {
      const i=queue[head++], x=i%w;
      for (const n of [x>0?i-1:-1,x<w-1?i+1:-1,i-w,i+w]) {
        if (n>=0 && n<mask.length && mask[n]) {mask[n]=0; queue[tail++]=n;}
      }
    }
    if (tail>w*h*Math.min(.12,minimumArea)) substantial++;
    if (substantial>1) return null;
    if (tail>w*h*minimumArea) best=queue.slice(0,tail);
  }
  if (!best.length) return null;
  const rows=new Int16Array(h).fill(w), ends=new Int16Array(h).fill(-1);
  const tops=new Int16Array(w).fill(h), bottoms=new Int16Array(w).fill(-1);
  let cx=0,cy=0;
  for (const i of best) {
    const y=Math.floor(i/w), x=i%w;
    rows[y]=Math.min(rows[y],x); ends[y]=Math.max(ends[y],x);
    tops[x]=Math.min(tops[x],y); bottoms[x]=Math.max(bottoms[x],y);
    cx+=x;cy+=y;
  }
  const centerTolerance=minimumArea<.25 ? .35 : .22;
  if (Math.abs(cx/best.length/w-.5)>centerTolerance || Math.abs(cy/best.length/h-.5)>centerTolerance) return null;
  const points=[];
  for (let y=0;y<h;y++) if(ends[y]>=0) points.push({x:rows[y],y},{x:ends[y],y});
  return {points,count:best.length,leftByRow:rows,rightByRow:ends,topByColumn:tops,bottomByColumn:bottoms};
}

export function enclosingRectangle(points) {
  const cross=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  points.sort((p,q)=>p.x-q.x||p.y-q.y);
  function half(input) {
    const edge=[];
    for(const p of input) {
      while(edge.length>=2 && cross(edge.at(-2),edge.at(-1),p)<=0) edge.pop();
      edge.push(p);
    }
    edge.pop();
    return edge;
  }
  const hull=half(points).concat(half(points.reverse()));
  // An enclosing rectangle alone would give even a printed circle four
  // right angles. Verify the observed silhouette itself has four page corners.
  const outline=[...hull];
  while(outline.length>4){
    let least=Infinity, index=0;
    for(let i=0;i<outline.length;i++){
      const cut=Math.abs(cross(outline[(i+outline.length-1)%outline.length],outline[i],outline[(i+1)%outline.length]));
      if(cut<least){least=cut;index=i;}
    }
    outline.splice(index,1);
  }
  const twiceArea = polygon => Math.abs(polygon.reduce((s,p,i)=>{
    const q=polygon[(i+1)%polygon.length];
    return s+p.x*q.y-p.y*q.x;
  },0));
  if(outline.length!==4 || twiceArea(outline)<.83*twiceArea(hull))return null;
  let area=Infinity, corners=null;
  for(let i=0;i<hull.length;i++) {
    const a=hull[i], b=hull[(i+1)%hull.length], dx=b.x-a.x, dy=b.y-a.y;
    const len=Math.hypot(dx,dy); if(!len) continue;
    const u=dx/len,v=dy/len;
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const p of hull) {
      const x=p.x*u+p.y*v, y=p.y*u-p.x*v;
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    const size=(right-left)*(bottom-top);
    if(size>=area) continue;
    area=size;
    corners=[[left,top],[right,top],[right,bottom],[left,bottom]].map(([x,y])=>({x:x*u-y*v,y:x*v+y*u}));
  }
  if(!corners) return null;
  const first=corners.reduce((k,p,i)=>p.x+p.y<corners[k].x+corners[k].y?i:k,0);
  return {area,outline,corners:corners.slice(first).concat(corners.slice(0,first))};
}

function confirmEdges(corners, distance, w, h, threshold) {
  const unit=Math.min(w,h), evidence=[];
  for(let i=0;i<4;i++) {
    const p=corners[i], q=corners[(i+1)%4], dx=q.x-p.x,dy=q.y-p.y,len=Math.hypot(dx,dy);
    let outside=0, confirmed=0;
    for(let j=1;j<=20;j++) {
      const x=p.x+dx*j/21,y=p.y+dy*j/21;
      const at=(offset)=>{
        const xx=Math.round(x-dy/len*offset*unit),yy=Math.round(y+dx/len*offset*unit);
        return xx<0||yy<0||xx>=w||yy>=h ? NaN : distance[yy*w+xx];
      };
      const exterior=[at(-.008),at(-.022),at(-.04)].filter(Number.isFinite);
      if(!exterior.length) continue;
      outside++;
      if (exterior.every(d=>d>threshold) && [.02,.045,.075].some(n=>at(n)<threshold)) confirmed++;
    }
    if(outside<7 || confirmed/outside<.55) return null;
    evidence.push(confirmed/outside);
  }
  return evidence;
}

function hasPrintedStrokes(corners, sample, w, h) {
  const {light,distance,threshold}=sample;
  const center=corners.reduce((a,p)=>({x:a.x+p.x/4,y:a.y+p.y/4}),{x:0,y:0});
  // Look for short dark strokes on both sides surrounded by lighter paper,
  // in several nonadjacent regions of the interior. Ignore long solid rules.
  const sides=corners.map((p,i)=>{
    const q=corners[(i+1)%4], dx=q.x-p.x,dy=q.y-p.y;
    return {x:p.x,y:p.y,dx,dy,margin:4*Math.hypot(dx,dy)};
  });
  const cells=new Set(), wideCells=new Set(), widths=new Uint32Array(19);
  let runs=0, active=0, scanned=0;
  for (let y=4; y<h-4; y+=2) {
    let run=0;
    for (let x=4;x<w-4;x++) {
      const i=y*w+x;
      const inside=sides.every(s=>s.dx*(y-s.y)-s.dy*(x-s.x)>s.margin);
      if(inside)scanned++;
      const local=inside && distance[i]<threshold*2 && light[i]+20<Math.min(light[i-3*w],light[i+3*w]);
      if(local){run++;active++;}else{
        if(run>=2 && run<=18){
          runs++;
          const cell=Math.floor((x-center.x)/w*5)+8*Math.floor((y-center.y)/h*5);
          cells.add(cell);
          widths[run]++;
          if (run>=5) wideCells.add(cell);
        }
        run=0;
      }
    }
  }
  // A regular weave produces the same short dash or square throughout.
  const variedWidths=widths.reduce((n,count)=>n+(count>=3),0);
  return runs>=16 && cells.size>=6 && wideCells.size>=3 && variedWidths>=3 && Math.max(...widths)<runs*.83 && active/scanned>.004 && active/scanned<.16;
}

export function detectOuterSheet(image,{isPaperQuad,closePlane}) {
  if(!image?.data || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
     image.width<48 || image.height<48 || image.data.length!==image.width*image.height*4) return null;
  const scale=Math.min(1,400/Math.max(image.width,image.height));
  const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
  if(Math.min(w,h)<48)return null;
  const sample=samplePaper(image,w,h);
  if(!sample)return null;
  const closed=closePlane(sample.confidence,w,h);
  // Remove two-pixel bridges to stray reflections. Tightening the confidence
  // plane would also erase the shaded corners of real forms.
  const mask=new Uint8Array(w*h);
  for(let y=2;y<h-2;y++) for(let x=2;x<w-2;x++) {
    const i=y*w+x;
    if(closed[i]>0 && closed[i-1]>0 && closed[i+1]>0 && closed[i-w]>0 && closed[i+w]>0 &&
       closed[i-2]>0 && closed[i+2]>0 && closed[i-2*w]>0 && closed[i+2*w]>0 &&
       closed[i-w-1]>0 && closed[i-w+1]>0 && closed[i+w-1]>0 && closed[i+w+1]>0) mask[i]=1;
  }
  const component=paperComponent(mask,w,h);
  if(!component)return null;
  const box=enclosingRectangle(component.points);
  if(!box || box.area>w*h*.95 || component.count/box.area<.78)return null;
  const outline=box.outline.map(p=>({x:p.x/(w-1),y:p.y/(h-1)}));
  if(!isPaperQuad(outline,image.width,image.height))return null;
  // Recover the erosion support before applying the caller’s 2% safety margin.
  const corners=box.corners.map((p,i)=>{
    const q=box.corners[(i+1)%4], r=box.corners[(i+3)%4];
    const a=Math.hypot(p.x-q.x,p.y-q.y),b=Math.hypot(p.x-r.x,p.y-r.y);
    return {x:p.x+2*(p.x-q.x)/a+2*(p.x-r.x)/b,y:p.y+2*(p.y-q.y)/a+2*(p.y-r.y)/b};
  });
  if(corners.some(p=>p.x<-3||p.y<-3||p.x>w+2||p.y>h+2))return null;
  const quad=corners.map(p=>({x:clamp(p.x/(w-1),1),y:clamp(p.y/(h-1),1)}));
  if(!isPaperQuad(quad,image.width,image.height))return null;
  const edges=confirmEdges(corners,sample.distance,w,h,sample.threshold);
  if(!edges || !hasPrintedStrokes(corners,sample,w,h))return null;
  const outerSheet={sourceWidth:image.width,sourceHeight:image.height,width:w,height:h,paperR:sample.paperR,paperG:sample.paperG,threshold:sample.threshold,
    leftByRow:component.leftByRow,rightByRow:component.rightByRow,
    topByColumn:component.topByColumn,bottomByColumn:component.bottomByColumn};
  return {found:true,outerSheet,corners:quad,rawCorners:quad,confidence:.90,method:'outer-paper-color',
    metrics:{exteriorSupport:edges,paperFill:component.count/box.area}};
}
