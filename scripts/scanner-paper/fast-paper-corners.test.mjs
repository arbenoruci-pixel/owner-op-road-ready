import assert from 'node:assert/strict';
import test from 'node:test';
import {findLiveDocumentCorners,findLivePageCorners} from '../../app/operator/liveDocCorners.js';
import {readCapturedBoundary} from '../../app/operator/podCornerSuggestion.js';
import {fastPaperCorners, findDocumentContour, findPaperContour, hasMultipleSheets} from '../../app/operator/fastPaperCorners.js';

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

// Draw the same form at either diagonal, with a patterned seat, stray cord,
// and a bright object near the paper. The real source photograph stays private.
function diagonalScene(paper) {
  const width=285, height=380;
  const data=new Uint8ClampedArray(width*height*4);
  const corners=paper.map(([x,y])=>({x:x*width,y:y*height}));
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const inside=corners.every((p,i)=>{
      const q=corners[(i+1)%4];
      return (q.x-p.x)*(y-p.y)-(q.y-p.y)*(x-p.x)>=0;
    });
    let value=62+(x*3+y*7)%14;
    if(y<25+.24*x && x<.48*width) value=170+(x+y)%11;
    if(Math.abs(y-.8*height-.09*x)<2) value=152;
    if(inside){
      value=202+Math.floor(8*x/width);
      const u=Math.floor(.83*x+.55*y),v=Math.floor(-.55*x+.83*y);
      if(v%16>=0 && v%16<2 && u%23>3 && u%23<15)value=65;
    }
    const i=4*(y*width+x);
    data[i]=data[i+1]=data[i+2]=value; data[i+3]=255;
  }
  return {width,height,data};
}

function assertTips(actual,expected,image) {
  assert.equal(actual?.length,4);
  actual.forEach((p,i)=>{
    const x=Math.max(0,Math.min(1,expected[i][0])), y=expected[i][1];
    assert.ok(Math.hypot((p.x-x)*image.width,(p.y-y)*image.height)<8,JSON.stringify({p,x,y}));
  });
}

test('diagonal sheets select all four paper tips in order on either side of 45 degrees',()=>{
  for(const tips of [
    [[.53,.14],[.935,.377],[.53,.88],[.09,.6]],
    [[.095,.389],[.513,.077],[.935,.626],[.512,.948]],
    [[.68,.105],[.955,.413],[.30,.855],[.039,.52]],
  ]) {
    const image=diagonalScene(tips), result=findPaperContour(image);
    assert.equal(result?.clipped,false,JSON.stringify(tips));
    assertTips(result.corners,tips,image);
    assertTips(fastPaperCorners(image),tips,image);
  }
});

test('one slightly clipped diagonal tip offers bounded review corners and cannot confirm a crop',()=>{
  const tips=[[.53,.115],[.976,.381],[.498,.874],[-.03,.531]];
  const image=diagonalScene(tips), result=findPaperContour(image);
  assert.equal(result?.clipped,true);
  assertTips(result.corners,tips,image);
  assert.equal(result.corners[3].x,0);
  assert.equal(fastPaperCorners(image),null);
  const missingTwo=diagonalScene([[.54,.16],[1.18,.39],[.48,.92],[-.28,.58]]);
  assert.equal(findPaperContour(missingTwo),null);
});

test('separate sheets need individual framing, while a sliver beside one close page is allowed', () => {
  function sheets(rectangles) {
    const image=scene({form:false});
    for (const [left,top,right,bottom] of rectangles) {
      for (let y=top;y<bottom;y++) for (let x=left;x<right;x++) {
        const i=4*(y*width+x);
        const ink=x>left+8 && x<right-8 && y>top+8 && y<bottom-8 && y%18<2 && x%13<8;
        image.data.fill(ink?30:208,i,i+3);
      }
    }
    return image;
  }
  const pair=sheets([[10,70,112,218],[122,69,228,216]]);
  assert.equal(hasMultipleSheets(pair),true);
  const close=sheets([[15,29,200,307],[213,39,250,311]]);
  assert.equal(hasMultipleSheets(close),false);
  assert.ok(fastPaperCorners(close));
  assert.equal(hasMultipleSheets(scene()),false);
});

test('paper edges on a cream tabletop can follow color when brightness matches', () => {
  for (const printed of [true,false]) {
    const image=scene({printed});
    for (let i=0; i<image.data.length; i+=4) {
      if (image.data[i]<48) {
        image.data[i]=185;
        image.data[i+1]=182;
        image.data[i+2]=163;
      }
    }
    const corners=fastPaperCorners(image);
    const hint=paper.map(p=>({x:p.x/width,y:p.y/height}));
    if (!printed) {
      assert.equal(corners,null);
      assert.equal(findPaperContour(image,hint),null,'a live outline alone cannot confirm blank source pixels');
      continue;
    }
    assert.ok(corners);
    corners.forEach((p,i)=>assert.ok(Math.hypot(p.x*width-paper[i].x,p.y*height-paper[i].y)<6));
    // Similar colors in the JPEG can join the desk and sheet in the mask.
    for(let y=125; y<146; y++) for(let x=0; x<42; x++) {
      const i=4*(y*width+x);
      image.data.fill(180,i,i+3);
    }
    for(let y=0; y<145; y++) for(let x=0; x<19; x++) image.data.fill(180,4*(y*width+x),4*(y*width+x)+3);
    for(let y=0; y<12; y++) for(let x=0; x<width; x++) image.data.fill(180,4*(y*width+x),4*(y*width+x)+3);
    assert.equal(findPaperContour(image),null);
    const recovered=findPaperContour(image,hint);
    assert.ok(recovered && !recovered.clipped);
    recovered.corners.forEach((p,i)=>assert.ok(Math.hypot(p.x*width-paper[i].x,p.y*height-paper[i].y)<6));
  }
});

test('thermal receipts keep their original proportions through live and saved corner confirmation',async () => {
  const width=360, height=480;
  function slips(centers,{printed=true,angle=0,cream=false}={}) {
    const data=new Uint8ClampedArray(width*height*4);
    const cos=Math.cos(angle),sin=Math.sin(angle);
    const bg=cream?[217,210,182,255]:[54,52,48,255];
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const i=4*(y*width+x);
      data.set(bg,i);
      for(const cx of centers) {
        const u=(x-cx)*cos+(y-height/2)*sin, v=-(x-cx)*sin+(y-height/2)*cos;
        if (Math.abs(u)>37 || Math.abs(v)>188) continue;
        const column=Math.floor(u+37),row=Math.floor(v+188);
        // Vary the length of item names and leave space before their amounts.
        const amount=column>54 && column<68;
        const item=column>=7 && column<24+(Math.floor(row/13)%4)*6;
        const ink=(item||amount) && row>20 && row<342 && row%13<4 && column%5<3;
        const tone=printed && ink ? 42 : 221;
        data.fill(tone,i,i+3);
      }
    }
    return {width,height,data};
  }
  const file={name:'thermal.jpg',size:17800,type:'image/jpeg',lastModified:100};
  for (const image of [slips([106]),slips([180],{angle:.36}),slips([180],{cream:true})]) {
    const live=await findLiveDocumentCorners(image);
    assert.equal(live?.narrowReceipt,true);
    assert.equal(live.clipped,false);
    assert.equal(findPaperContour(image),null,'a BOL still needs its usual page area');
    const capture={version:1,file,width,height,livePageCorners:live.corners};
    const saved=await readCapturedBoundary(file,capture,image,findDocumentContour,async()=>null);
    assert.deepEqual(saved.confirmed,live.corners);
  }
  for (const image of [slips([]),slips([180],{printed:false})]) {
    assert.equal(await findLiveDocumentCorners(image),null,'a bright strip or table has no printed page');
  }
  const pair=slips([108,248]);
  assert.equal(hasMultipleSheets(pair,true),true);
  assert.equal((await findLiveDocumentCorners(pair)).multipleSheets,true);
});

// A shaded gray form on folded magenta cloth has strong average brightness
// contrast, but the bright folds join the paper in every luminance mask.
// Keep customer photos private; reproduce those measured scene conditions here.
function coloredClothScene({form=true,printed=true,phase=0,clipped=false}={}) {
  const width=336,height=448;
  const tips=[[.13,.13],[.82,.12],[.88,.84],[.10,.89]];
  const corners=tips.map(([x,y])=>({x:x*width-(clipped?55:0),y:y*height}));
  const data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const inside=form&&corners.every((p,i)=>{
      const q=corners[(i+1)%4];
      return (q.x-p.x)*(y-p.y)-(q.y-p.y)*(x-p.x)>=0;
    });
    const fold=45+135*(.5+.5*Math.sin(x/41+y/71+phase))**2;
    let rgb=[Math.min(255,fold*1.45),fold*.52,fold*1.03];
    if(inside) {
      let shade=158+24*x/width-35*(.5+.5*Math.sin(x/41+y/83));
      if(printed&&x>50&&x<270&&y>75&&y<345&&y%21<3&&x%16<11) shade=49;
      rgb=[shade,shade,shade];
    }
    data.set([...rgb,255],4*(y*width+x));
  }
  return {image:{width,height,data},tips};
}

test('colored folds cannot hide a complete printed sheet after luminance masks fail',async()=>{
  for(const phase of [0,1,2,3,4,5]) {
    const {image,tips}=coloredClothScene({phase}), before=image.data.slice();
    const contour=findPaperContour(image);
    assert.equal(contour?.clipped,false,'four physical sides are visible');
    assertTips(contour.corners,tips,image);
    assert.equal(hasMultipleSheets(image),false);
    for(const [liveDetector,savedDetector] of [[findLivePageCorners,findPaperContour],[findLiveDocumentCorners,findDocumentContour]]) {
      const live=await liveDetector(image);
      assert.equal(live?.method,'paper-contour','BOL and receipt profiles find the outline without a model');
      assert.equal(live.clipped,false);
      const file={name:'form.jpg',size:24000,type:'image/jpeg',lastModified:1};
      const capture={version:1,file,width:image.width,height:image.height,livePageCorners:live.corners};
      const saved=await readCapturedBoundary(file,capture,image,savedDetector,async()=>null);
      assert.deepEqual(saved.confirmed,live.corners,'saved photo independently confirms the same physical paper');
    }
    assert.deepEqual(image.data,before,'finding edges preserves all source pixels');
  }
});

test('colored fabric, blank paper and missing sides still cannot confirm a document',()=>{
  for(const options of [{form:false},{printed:false},{clipped:true}]) {
    const {image}=coloredClothScene(options);
    assert.equal(findPaperContour(image),null,JSON.stringify(options));
    assert.equal(findDocumentContour(image),null,JSON.stringify(options));
  }
  const {image}=coloredClothScene({form:false});
  for(const [left,top,right,bottom] of [[15,95,151,290],[168,94,304,289]]) {
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
      const ink=x>left+9&&x<right-9&&y>top+9&&y<bottom-9&&y%18<3&&x%13<8;
      image.data.fill(ink?30:218,4*(y*image.width+x),4*(y*image.width+x)+3);
    }
  }
  assert.equal(findPaperContour(image),null,'color fallback cannot combine two sheets across a bright fold');
  assert.equal(findDocumentContour(image),null,'neither profile can confirm two sheets as one physical paper');
});
