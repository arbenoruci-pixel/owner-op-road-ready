import assert from 'node:assert/strict';
import test from 'node:test';
import {fastPaperCorners} from '../../app/operator/fastPaperCorners.js';

const width=250, height=340;
const paper=[{x:35,y:32},{x:215,y:23},{x:224,y:284},{x:24,y:302}];

function scene({form=true,printed=true, clipped=false, innerRule=false}={}) {
  const data=new Uint8ClampedArray(width*height*4);
  const corners=paper.map(p=>({...p,x:p.x-(clipped?70:0)}));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const inside=form&&corners.every((p,i)=>{
      const q=corners[(i+1)%4];
      return (q.x-p.x)*(y-p.y)-(q.y-p.y)*(x-p.x)>=0;
    });
    let light=inside?170+Math.floor(25*x/width) : 37+(x*13+y*7)%11;
    if(innerRule)light=205;
    if(innerRule&&x>20&&x<width-20&&y>20&&y<height-20&&(x<26||x>width-27||y<26||y>height-27))light=25;
    if(inside&&printed&&x>56&&x<190&&y>58&&y<240&&y%20<4&&(x%15<10))light=54;
    const i=4*(y*width+x);
    data[i]=data[i+1]=data[i+2]=light;data[i+3]=255;
  }
  return {width,height,data};
}
test('paper contour follows a perspective form on a textured dark seat without loading the model',()=>{
  const result=fastPaperCorners(scene());
  assert.ok(result);
  result.forEach((p,i)=>assert.ok(Math.hypot(p.x*width-paper[i].x,p.y*height-paper[i].y)<6));
});
test('missing sides, a blank rectangle, a dark seat and a printed interior rule have no contour',()=>{
  for(const options of [{clipped:true},{printed:false},{form:false},{innerRule:true}]) {
    assert.equal(fastPaperCorners(scene(options)),null,JSON.stringify(options));
  }
});
