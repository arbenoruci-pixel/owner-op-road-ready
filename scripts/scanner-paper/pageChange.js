// High-detail comparison for two BOL/POD exposures with the same broad layout.
// Only the immediately preceding sheet has a reference, held in memory.
export const detailWidth=448, detailHeight=576;

// Normalize ink strength independently in each small area. Shadows and
// exposure changes then affect paper and nearby text together.
export function inkMap(gray){
  const width=detailWidth, height=detailHeight;
  const ink=new Uint8Array(width*height);
  for(let top=0;top<height;top+=16)for(let left=0;left<width;left+=16){
    let paper=0;
    for(let y=top;y<top+16;y+=2)for(let x=left;x<left+16;x+=2){
      paper=Math.max(paper,gray[y*width+x]);
    }
    if(paper<120){
      // A dark heading can occupy a complete tile. Do not confuse its
      // white lettering with a disappearing page when the grid shifts.
      for(let y=Math.max(0,top-12);y<Math.min(height,top+28);y+=4)
        for(let x=Math.max(0,left-12);x<Math.min(width,left+28);x+=4)
          paper=Math.max(paper,gray[y*width+x]);
    }
    if(paper<64)continue;
    const gain=355/paper;
    for(let y=top;y<top+16;y++)for(let x=left;x<left+16;x++){
      const i=y*width+x;
      ink[i]=Math.max(0,Math.min(200,(paper-gray[i])*gain-32));
    }
  }
  return ink;
}

// Match a patch to the closest printing in the other view. Search a few
// pixels around the rectified position to account for small hand movements.
const shifts=[0,-1,1,-2,2,-3,3];
// Ignore anti-aliasing if the same ink lies immediately beside a pixel.
function nearby(ink,i){
  const w=detailWidth;
  return Math.max(ink[i],ink[i-1],ink[i+1],ink[i-w],ink[i+w],
    ink[i-w-1],ink[i-w+1],ink[i+w-1],ink[i+w+1]);
}
function residual(a,b,start){
  let best=Infinity,offset=0;
  for(const dy of shifts)for(const dx of shifts){
    let score=0;
    const delta=dy*detailWidth+dx;
    for(let y=0;y<16 && score<best;y+=2){
      const row=start+y*detailWidth;
      for(let i=row;i<row+16;i+=2){
        const d=Math.abs(a[i]-b[i+delta])-40;
        if(d>0)score+=d*d;
      }
    }
    if(score<best){best=score;offset=delta;}
    if(best===0)return 0;
  }
  // Revisit the best alignment at full resolution for small digits.
  let error=0;
  for(let y=0;y<16;y++){
    const row=start+y*detailWidth;
    for(let i=row;i<row+16;i++){
      const j=i+offset;
      const d=Math.abs(a[i]-b[j])-40;
      if(d<=0)continue;
      const missing=(a[i]>b[j] ? a[i]-nearby(b,j) : b[j]-nearby(a,i))-40;
      error+=.16*d*d+(missing>0?missing*missing:0);
    }
  }
  return error/102400;
}

// Learn the difference between one changed field and global misregistration.
// Use the strongest local mismatch relative to the rest of this particular form.
export function comparePrintDetails(before,after){
  if(!before || !after || before.length!==detailWidth*detailHeight || before.length!==after.length)return null;
  let peak=0, next=0, ink=0, x=0, y=0, good=0, sum=0, large=0;
  for(let top=8;top<detailHeight-16;top+=16)for(let left=8;left<detailWidth-16;left+=16){
    const start=top*detailWidth+left;
    let active=0;
    for(let j=0;j<16;j+=2){
      const row=start+j*detailWidth;
      for(let i=row;i<row+16;i+=2)if((before[i]|after[i])>=64)active++;
    }
    if(active<2)continue;
    ink++;
    const d=residual(before,after,start);
    if(d<=.20)good++;
    if(d>2)large++;
    sum+=Math.min(d,8);
    if(d>peak){next=peak;peak=d;x=left;y=top;}
    else if(d>next)next=d;
  }
  if(ink<20)return null;
  const baseline=(sum-Math.min(peak,8))/ink;
  const features=[Math.log1p(peak),Math.log1p(next),good/ink,baseline,large/ink,
    Math.log1p(peak/(.001+baseline))];
  return {x,y,features};
}

// Logistic regression fitted offline with train-page-change.mjs on synthetic
// form pairs. Prioritize avoiding an extra copy over resolving every digit.
const weights=[-7.3503,1.9825,.0836,-2.9353,-.9078,.3792,1.391];
function score(match){
  return match.features.reduce((sum,v,i)=>sum+v*weights[i+1],weights[0]);
}

export function changedField(before,after){
  const match=comparePrintDetails(before,after);
  if(!match || score(match)<-2)return null;
  // A stroke can appear to vanish under a tiny grid shift. Look in both
  // directions and require the change to be in the same part of the form.
  const reverse=comparePrintDetails(after,before);
  if(!reverse || Math.hypot(match.x-reverse.x,match.y-reverse.y)>24)return null;
  const strongest=Math.max(score(match),score(reverse));
  if(strongest>2 && Math.min(score(match),score(reverse))>0)return {x:match.x,y:match.y};
  // A single page digit is useful only when the rest of the form is nearly
  // pixel-identical. A moving sheet cannot use this lower confidence path.
  if(strongest<=0 || match.features[3]>.001 || reverse.features[3]>.001)return null;
  let outside=0,inside=0;
  for(let i=0;i<before.length;i++){
    if(Math.abs(before[i]-after[i])<70)continue;
    if(Math.abs(i%detailWidth-match.x-8)<=16 && Math.abs((i/detailWidth|0)-match.y-8)<=16)inside++;
    else if(++outside>8)return null;
  }
  return inside>=8 ? {x:match.x,y:match.y} : null;
}
