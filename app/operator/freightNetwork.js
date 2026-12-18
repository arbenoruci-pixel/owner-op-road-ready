// USDOT/BTS Freight Analysis Framework 5, National Transportation Atlas Database
// https://catalog.data.gov/dataset/freight-analysis-framework-faf5-network-links
// Public-domain 2017 base network (published 2022) + 2025 Census ZCTA points.
// The reduced graph retains US highway link directions, lengths and speed-based
// time costs. Excludes ferries, centroid links and marked truck prohibitions /
// restrictions. ZIP connectors approximate local access. Estimates only, never
// turn-by-turn guidance or verification of clearances or current restrictions.
const asset = '/miles/faf5-v1.bin';
const digest = 'c6dd05faaa9d3eded1fb989a53918a1c326d4d41ad441673eeaf73acb3d09b9c';
const archiveBytes = 2977950;
const nodeCount = 250579;
const edgeCount = 528342;
const zipCount = 32699;

function check(valid) {
  if (!valid) throw new Error('Invalid freight mileage data');
}

// Decode unsigned varints into compressed sparse rows. A row holds each
// outgoing edge's signed destination delta, travel seconds, and thousandths
// of a mile. ZIP access records hold nodes and hundredths of a mile.
export function decodeFreightNetwork(bytes) {
  check(bytes.length===archiveBytes);
  let pos=0;
  function read() {
    let x=0;
    for (let shift=0;shift<=21;shift+=7) {
      const b=bytes[pos++];
      x|=(b&127)<<shift;
      if (b<128) return x;
    }
    throw new Error('Bad mileage record');
  }
  check(read()===nodeCount && read()===edgeCount);
  const first=new Uint32Array(nodeCount+1);
  const dest=new Uint32Array(edgeCount);
  const seconds=new Uint32Array(edgeCount);
  const lengths=new Uint32Array(edgeCount);
  let edge=0;
  for (let i=0;i<nodeCount;i++) {
    first[i]=edge;
    const end=edge+read();
    check(end<=edgeCount);
    for (;edge<end;edge++) {
      const offset=read();
      const node=i+((offset&1) ? -((offset+1)>>1) : offset>>1);
      check(node>=0 && node<nodeCount);
      dest[edge]=node;
      seconds[edge]=read();
      lengths[edge]=read();
    }
  }
  first[nodeCount]=edge;
  check(edge===edgeCount && read()===zipCount);
  const access=new Map();
  for (let i=0;i<zipCount;i++) {
    const zip=read(), count=read(), entries=[];
    check(zip<100000 && count>0 && count<=4);
    for (let j=0;j<count;j++) {
      const node=read(), miles=read()/100;
      check(node<nodeCount && miles<=12);
      entries.push({node,miles});
    }
    access.set(zip,entries);
  }
  check(pos===bytes.length && access.size===zipCount);

  // Reuse scratch memory for successive calculations. Only ZIP pairs and
  // numbers go into the in-memory cache, never actual load data or addresses.
  const times=new Float64Array(nodeCount), miles=new Float64Array(nodeCount);
  const heap=new Uint32Array(edgeCount+8), priority=new Float64Array(edgeCount+8);
  const answers=new Map();
  function search(origins,targets) {
    let size=0;
    function push(node,time,distance) {
      let i=++size;
      while (i>1 && priority[i>>1]>time) {
        heap[i]=heap[i>>1]; priority[i]=priority[i>>1]; i>>=1;
      }
      heap[i]=node; priority[i]=time;
      times[node]=time; miles[node]=distance;
    }
    // Multi-source Dijkstra. Each end also includes the local connector at
    // 20 mph. Minimize modeled travel time and return the corresponding length.
    times.fill(Infinity);
    for (const start of origins) push(start.node,start.miles*180,start.miles);
    let best=Infinity, total=null;
    while (size) {
      const u=heap[1], time=priority[1], tail=priority[size], last=heap[size--];
      if (time>=best) break;
      let i=1;
      while (2*i<=size) {
        let child=2*i;
        if (child<size && priority[child+1]<priority[child]) child++;
        if (priority[child]>=tail) break;
        heap[i]=heap[child]; priority[i]=priority[child]; i=child;
      }
      priority[i]=tail; heap[i]=last;
      if (time>times[u]) continue;
      for (let k=0;k<targets.length;k++) {
        const end=targets[k];
        if (u===end.node && time+end.miles*180<best) {
          best=time+end.miles*180;
          total=miles[u]+end.miles;
        }
      }
      for (let j=first[u];j<first[u+1];j++) {
        const v=dest[j], next=time+seconds[j];
        if (next<times[v] && next<best) push(v,next,miles[u]+lengths[j]/1000);
      }
    }
    // Don't present a connector-dominated, very short local hop as road miles.
    if (total===null || total<3 || total<=(origins[0].miles+targets[0].miles)*1.25) return null;
    return Math.round((total+1e-8)*10)/10;
  }
  function has(zip) {return /^\d{5}$/.test(zip) && access.has(+zip);}
  function road(from,to) {
    if (!has(from) || !has(to) || +from===+to) return null;
    const key=from+'-'+to;
    if (answers.has(key)) return answers.get(key);
    const result=search(access.get(+from),access.get(+to));
    if (answers.size>=384) answers.delete(answers.keys().next().value);
    answers.set(key,result);
    return result;
  }
  return {has,road};
}

async function readResponse(response) {
  if (!response?.ok) return null;
  const bytes=new Uint8Array(await response.arrayBuffer());
  check(bytes.byteLength===archiveBytes);
  if (globalThis.crypto?.subtle) {
    const hash=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes));
    check(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')===digest);
  }
  return decodeFreightNetwork(bytes);
}

async function getNetwork() {
  let cache;
  try {
    cache=await globalThis.caches?.open('myload-public-mileage-v1');
    const stored=await readResponse(await cache?.match(asset));
    if (stored) return stored;
  } catch { /* Private browsing, storage pressure or damaged copy. */ }
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),9000);
  try {
    const response=await fetch(asset,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if (!response.ok) return null;
    const copy=cache && response.clone();
    const network=await readResponse(response);
    if (network && copy) cache.put(asset,copy).catch(()=>{});
    return network;
  } finally {clearTimeout(timer);}
}

let shared;
export function loadFreightNetwork() {
  if (typeof window==='undefined') return Promise.resolve(null);
  shared ??=getNetwork().catch(()=>null).then(result=>{
    if (!result) shared=null;
    return result;
  });
  return shared;
}
