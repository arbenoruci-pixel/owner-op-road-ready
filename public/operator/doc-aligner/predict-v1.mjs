// DocAligner LC100 expects the entire upright image resized to a 256px square,
// then BGR channel-first float input in [0,1] (DocsaidLab heatmap_reg/infer.py).
const edgeMargin=.06;
export function prepareInput({width,height,data}, margin=0) {
  const size=256, plane=size*size, tensor=new Float32Array(3*plane);
  if(margin)tensor.fill(48/255);
  for(let y=0;y<size;y++){
    const v=(y+.5)/size*(1+2*margin)-margin;
    if(v<0 || v>1)continue;
    const sy=Math.max(0,Math.min(height-1,v*height-.5));
    const y0=Math.floor(sy), y1=Math.min(height-1,y0+1), fy=sy-y0;
    for(let x=0;x<size;x++){
      const u=(x+.5)/size*(1+2*margin)-margin;
      if(u<0 || u>1)continue;
      const sx=Math.max(0,Math.min(width-1,u*width-.5));
      const x0=Math.floor(sx), x1=Math.min(width-1,x0+1), fx=sx-x0;
      const a=4*(y0*width+x0), b=4*(y0*width+x1), c=4*(y1*width+x0), d=4*(y1*width+x1);
      for(let channel=0;channel<3;channel++){
        const k=2-channel;
        const top=data[a+k]*(1-fx)+data[b+k]*fx, bottom=data[c+k]*(1-fx)+data[d+k]*fx;
        tensor[channel*plane+y*size+x]=(top*(1-fy)+bottom*fy)/255;
      }
    }
  }
  return tensor;
}

// Locate the largest connected island over the model's published threshold.
// If another similarly sized island is far away it could be a different page.
function locateCorner(map,width,height){
  const visited=new Uint8Array(map.length), queue=new Int32Array(map.length);
  let best=null, second=null;
  for(let i=0;i<map.length;i++){
    if(visited[i] || !(map[i]>=.3))continue;
    let tail=1, sumX=0, sumY=0, peak=0;
    queue[0]=i;visited[i]=1;
    for(let head=0;head<tail;head++){
      const index=queue[head],x=index%width,y=Math.floor(index/width);
      sumX+=x;sumY+=y;peak=Math.max(peak,map[index]);
      for(let ny=Math.max(0,y-1);ny<=Math.min(height-1,y+1);ny++){
        for(let nx=Math.max(0,x-1);nx<=Math.min(width-1,x+1);nx++){
          const neighbor=ny*width+nx;
          if(!visited[neighbor] && map[neighbor]>=.3){visited[neighbor]=1;queue[tail++]=neighbor;}
        }
      }
    }
    const hit={area:tail,x:(sumX/tail+.5)/width,y:(sumY/tail+.5)/height,peak};
    if(!best || tail>best.area){second=best;best=hit;}
    else if(!second || tail>second.area)second=hit;
  }
  if(!best || best.area>.15*map.length)return null;
  if(second && second.area>=.6*best.area && Math.hypot(second.x-best.x,second.y-best.y)>.09)return null;
  return best;
}

export function decodeHeatmaps({dims,data}){
  const [batch,channels,h,w]=dims, plane=w*h;
  if(batch!==1 || channels!==4 || h!==128 || w!==128 || data.length!==4*plane)return null;
  const hits=[];
  for(let i=0;i<4;i++){
    const hit=locateCorner(data.subarray(i*plane,(i+1)*plane),w,h);
    if(!hit)return null;
    hits.push(hit);
  }
  const cx=hits.reduce((s,p)=>s+p.x,0)/4, cy=hits.reduce((s,p)=>s+p.y,0)/4;
  hits.sort((a,b)=>Math.atan2(a.y-cy,a.x-cx)-Math.atan2(b.y-cy,b.x-cx));
  const start=hits.reduce((k,p,i)=> p.x+p.y < hits[k].x+hits[k].y ? i:k,0);
  const ordered=hits.map((_,i)=>hits[(i+start)%4]);
  for(let i=0;i<4;i++){
    const [a,b,c]=[ordered[i],ordered[(i+1)%4],ordered[(i+2)%4]];
    if((b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)<=0)return null;
  }
  const peaks=ordered.map(p=>p.peak);
  return {corners:ordered.map(({x,y})=>({x,y})),confidence:Math.min(...peaks),peaks};
}

// Border-touching pages can look like the full camera frame. Try one modest
// surround only if the native frame contains light, near-neutral edge pixels.
function paperAtEdge({width,height,data}){
  let paper=0;
  for(let i=0;i<32;i++){
    const x=Math.floor((i+.5)*width/32), y=Math.floor((i+.5)*height/32);
    for(const [px,py] of [[x,0],[x,height-1],[0,y],[width-1,y]]){
      const index=4*(py*width+px), r=data[index], g=data[index+1], b=data[index+2];
      if((r+g+b)/3>140 && Math.max(r,g,b)-Math.min(r,g,b)<55 && ++paper>=4)return true;
    }
  }
  return false;
}

export function projectPadded(result){
  if(!result || result.confidence<.60)return null;
  const remap=v=>v*(1+2*edgeMargin)-edgeMargin;
  const corners=result.corners.map(p=>({x:remap(p.x),y:remap(p.y)}));
  if(corners.some(p=>p.x<-.015 || p.x>1.015 || p.y<-.015 || p.y>1.015))return null;
  if(!corners.some(p=>Math.min(p.x,p.y,1-p.x,1-p.y)<.025))return null;
  const clip=v=>Math.max(0,Math.min(1,v));
  return {...result,corners:corners.map(p=>({x:clip(p.x),y:clip(p.y)}))};
}

let ort, session;
async function infer(image,margin=0){
  const input=new ort.Tensor('float32',prepareInput(image,margin),[1,3,256,256]);
  let outputs;
  try{
    outputs=await session.run({img:input});
    return decodeHeatmaps(outputs.heatmap);
  }finally{
    input.dispose();
    for(const value of Object.values(outputs || {}))value.dispose();
  }
}
async function processRequest(msg){
  if(msg.type==='init'){
    ort=await import(msg.runtimeUrl);
    ort.env.wasm.numThreads=1;
    ort.env.wasm.proxy=false;
    // Emscripten resolves a sibling WASM URL even when wasmBinary is present.
    // Explicit Blob URLs work offline and give it a valid locateFile result.
    ort.env.wasm.wasmPaths={mjs:msg.glueUrl, wasm:msg.wasmUrl};
    session=await ort.InferenceSession.create(new Uint8Array(msg.model),{executionProviders:['wasm']});
    return true;
  }
  const first=await infer(msg.image);
  if(first || !paperAtEdge(msg.image))return first;
  return projectPadded(await infer(msg.image,edgeMargin));
}
if(typeof self!=='undefined' && typeof document==='undefined'){
  self.onmessage=async ({data})=>{
    try{self.postMessage({value:await processRequest(data)});}
    catch{self.postMessage({error:true});}
  };
}
