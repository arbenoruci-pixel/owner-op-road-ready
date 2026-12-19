import test from 'node:test';
import assert from 'node:assert/strict';
import {findPaperContour,findDocumentContour,fastPaperCorners} from '../../app/operator/fastPaperCorners.js';
import {measureLiveContour} from '../../app/operator/liveContourMeasure.js';
import {readCapturedBoundary,reviewedDocCorners} from '../../app/operator/podCornerSuggestion.js';

// Synthetic form with shadows on grey pile, or across a cream desk edge.
// Draw fibres independently of the form so each seed can move bright tufts
// towards a different page corner. Neither scene contains a camera overlay.
function scene({seed=1,desk=false,printed=true,form=true,clip=0,angle=0,pair=false,lum=130,noise=170}={}) {
  const width=336,height=448,data=new Uint8ClampedArray(width*height*4);
  const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
  const tips=[[.15,.125],[.84,.115],[.884,.88],[.11,.9]].map(([x,y])=>{
    x=(x-.5)*width;y=(y-.5)*height;
    return {x:width/2+x*Math.cos(angle)-y*Math.sin(angle)-clip,y:height/2+x*Math.sin(angle)+y*Math.cos(angle)};
  });
  const buf=new Float32Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x;
    const inside=form && tips.every((a,j)=>{
      const b=tips[(j+1)%4];return (b.x-a.x)*(y-a.y)-(b.y-a.y)*(x-a.x)>=0;
    }) && (!pair||Math.abs(x-width/2)>11);
    const tone=buf[i]=8+Math.pow(random(),2.2)*noise;
    let light=.30*tone+.35*(buf[i-1]||tone)+.35*(buf[i-width-1]||tone),red=0,blue=0;
    if(desk) {
      light=y<height*.18||x+y*.49<width*.66 ? 116 : 28;
      if(light>40){red=5;blue=9;}
    }
    if(inside) {
      light=lum+.03*x-.06*y;
      if(printed&&x>86&&x<245&&y>105&&y<360&&y%22<3&&x%16<11)light=40;
      red=blue=desk?4:0;
    }
    data[4*i]=light+red;data[4*i+1]=light;data[4*i+2]=light-blue;data[4*i+3]=255;
  }
  return {image:{width,height,data},tips};
}

test('a shadowed printed sheet stays inside the padded outline on high-contrast carpet and mixed desktop surfaces',async()=>{
  for(const settings of [
    {angle:.07,noise:170},{angle:-.14,noise:185},{angle:.07,noise:130,lum:112},
    {desk:true,angle:0},{desk:true,angle:.16},
  ])for(const seed of [1,2,3,4,5,6]){
    const {image,tips}=scene({...settings,seed});
    const {width,height}=image, before=image.data.slice();
    const result=measureLiveContour(image);
    const label=JSON.stringify({...settings,seed});
    assert.equal(result?.clipped,false,label);
    const corners=reviewedDocCorners(result,width,height);
    result.corners.forEach((p,i)=>{
      const q=tips[i];
      assert.ok(Math.hypot(q.x-p.x*width,q.y-p.y*height)<6,label);
    });
    for(const tip of tips)corners.forEach((a,i)=>{
      const b=corners[(i+1)%4];
      assert.ok((b.x-a.x)*(tip.y/height-a.y)-(b.y-a.y)*(tip.x/width-a.x)>=0,label);
    });
    if(settings.desk)assert.equal(result.mixedSurface,true,label);
    else {
      const file={name:'sheet.jpg',size:123,type:'image/jpeg',lastModified:1};
      const captured=await readCapturedBoundary(file,{version:1,file,width,height,livePageCorners:corners},
        image,findPaperContour,()=>assert.fail('unnecessary model fallback'));
      assert.deepEqual(captured.confirmed,corners,label);
    }
    assert.deepEqual(before,image.data);
  }
});

test('texture and color separation never replace missing print, physical edges or a single page',()=>{
  for(const desk of [false,true])for(const options of [{printed:false},{form:false},{clip:75},{pair:true}]){
    const {image}=scene({desk,...options});
    assert.equal(fastPaperCorners(image),null,JSON.stringify({desk,...options}));
    assert.equal(findDocumentContour(image),null,JSON.stringify({desk,...options}));
  }
});

test('mixed backgrounds need a second reading and extra margin on the saved page',async()=>{
  const {image}=scene({desk:true});
  const {width,height}=image;
  const file={name:'sheet.jpg',size:123,type:'image/jpeg',lastModified:1};
  const contour=findPaperContour(image);
  const live=reviewedDocCorners(contour,width,height);
  for(const purpose of ['pod','bol']){
    const read=(livePageCorners,predict)=>readCapturedBoundary(file,{version:1,file,width,height,livePageCorners},
      image,findPaperContour,predict,purpose);
    const fast=await read(live,()=>assert.fail('matching preview already confirmed'));
    assert.ok(fast.confirmed[0].x<live[0].x && fast.confirmed[2].y>live[2].y);
    const shifted=live.map(p=>({...p,x:p.x+.03}));
    for(const preview of [null,shifted]){
      const uncertain=await read(preview,async()=>null);
      assert.equal(uncertain.confirmed,undefined);
      assert.deepEqual(uncertain.suggested,fast.confirmed);
      const corroborated=await read(preview,async()=>({corners:contour.corners}));
      assert.deepEqual(corroborated.confirmed,fast.confirmed);
    }
  }
});
