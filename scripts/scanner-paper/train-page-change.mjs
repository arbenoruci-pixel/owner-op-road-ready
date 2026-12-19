// Offline calibration, runnable with Node alone. No driver data or network.
// Generate pairs of rectified forms with controlled changes to the ink.
// Refit with: node scripts/scanner-paper/train-page-change.mjs
import {inkMap,comparePrintDetails,detailWidth as w,detailHeight as h} from './pageChange.js';
import {pathToFileURL} from 'node:url';

export function samplePair(seed,change){
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const page=new Uint8Array(w*h).fill(240);
  function stroke(x,y,width,height,v=35){
    for(let j=y;j<y+height;j++)page.fill(v,w*j+x,w*j+x+width);
  }
  const left=22+Math.floor(random()*290),top=30+Math.floor(random()*495);
  const line=15+Math.floor(random()*15);
  for(let y=20;y<h-20;y+=line){
    if(Math.abs(y-top)<20)continue;
    if(random()<.15){stroke(24,y,400,random()<.5?2:15);continue;}
    for(let x=24;x<408;x+=7){
      if(random()<.4)continue;
      stroke(x,y,1+Math.floor(random()*3),5+Math.floor(random()*5));
      stroke(x,y+2,4,1);
    }
  }
  // Original number. Simulate a change of digit, field or pen strokes.
  stroke(left+3,top,2,10);
  stroke(left,top+9,8,1);
  const before=page.slice();
  if(change){
    stroke(left,top,8,10,240);
    stroke(left,top,7,2);stroke(left+5,top,2,5);
    stroke(left,top+4,6,2);stroke(left,top+4,2,6);stroke(left,top+8,8,2);
    const count=change===1?0:change===2?9:34;
    for(let k=0;k<count;k++)stroke(left+10+k*3,top+Math.floor(4*random()),2,4+Math.floor(7*random()));
    if(change===4)for(let i=0;i<3;i++)stroke(left+24,top+10+i*4,72,1);
  }
  function expose(input,dx,dy){
    const level=.53+.45*random(), noise=2+12*random(), tilt=random()-.5;
    const whole=Math.floor(dx)+w*Math.floor(dy),u=dx-Math.floor(dx),v=dy-Math.floor(dy);
    const gray=new Uint8ClampedArray(w*h);
    for(let y=6;y<h-6;y++){
      const gain=level*(1+tilt*(y/h-.5));
      for(let i=y*w+6;i<(y+1)*w-6;i++){
        const k=i+whole;
        const a=input[k]*(1-u)+input[k+1]*u,b=input[k+w]*(1-u)+input[k+w+1]*u;
        gray[i]=(a*(1-v)+b*v)*gain + random()*noise;
      }
    }
    return inkMap(gray);
  }
  const dx=random(),dy=random(),steady=random()<.35;
  const a=expose(before,dx,dy);
  const drift=random()<.85 ? 2.25 : 4.5;
  const b=steady ? expose(page,dx,dy) : expose(page,(random()*2-1)*drift,(random()*2-1)*drift);
  return {a,b};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const examples=[];
  for(let i=0;i<1600;i++){
    const change=i%2?0:1+i/2%4;
    const {a,b}=samplePair(i+4819,change);
    const {features}=comparePrintDetails(a,b);
    examples.push({x:[1,...features],y:Number(change>0),change});
  }
  // Binary logistic regression. A re-shot sheet costs more than a missed field.
  const weights=Array(7).fill(0);
  const score=x=>weights.reduce((n,k,i)=>n+k*x[i],0);
  const train=examples.slice(0,1280),test=examples.slice(1280);
  for(let step=0;step<2200;step++){
    const grad=weights.map(n=>-n*.04);
    for(const {x,y} of train){
      const err=(y-1/(1+Math.exp(-score(x))))*(y?1:4);
      for(let j=0;j<x.length;j++)grad[j]+=err*x[j];
    }
    for(let j=0;j<grad.length;j++)weights[j]+=.25*grad[j]/train.length;
  }
  console.log('Coefficients',weights.map(n=>+n.toFixed(4)));
  for(let type=0;type<5;type++){
    const scores=test.filter(e=>e.change===type).map(e=>score(e.x)).sort((a,b)=>a-b);
    console.log(type,scores.length,scores.filter(n=>n>2).length,[scores[0],scores[Math.floor(scores.length/2)],scores.at(-1)]);
  }
}
