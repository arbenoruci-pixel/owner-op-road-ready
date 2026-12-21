// Read in the signed-in owner's RoadReady session. RLS still applies to every
// row and original. A carrier membership establishes custody, not who drove.
const loadFields = 'id,operator_id,load_number,broker_name,status,pickup_at,pickup_timezone,delivery_at,delivery_timezone,actual_delivery_date,pickup_address,delivery_address';
const documentFields = 'id,load_id,kind,file_name,mime_type,byte_size,sha256,is_ready,is_current,revision,created_at';
const originalFields = documentFields + ',storage_backend,storage_path,chunk_count';

function accountOnDevice() {
  return typeof window === 'undefined' ? '' : window.localStorage.getItem('owner-op-account-data-owner-v1');
}

async function defaultClient() {
  const {cloudClient} = await import('../../../../lib/owner-op-cloud/client.js');
  return cloudClient();
}

async function ownerSession(client, accountId, activeAccount) {
  const {data: auth, error: authError} = await client.auth.getSession();
  if (authError) throw authError;
  return auth?.session?.user?.id === accountId && activeAccount() === accountId ? auth.session : null;
}

// Observe the verified device without requesting activation or a logbook transfer.
async function deviceIdentity(session) {
  const {deviceSessionStatus, sessionId} = await import('../../../../lib/owner-op-cloud/deviceSessionV110463.js');
  const lease = deviceSessionStatus();
  const installation = window.localStorage.getItem('owner-op-cloud-mirror-v1:device');
  if (!installation || !lease?.active || lease.receive || lease.uid !== session.user.id ||
      !lease.sid || lease.sid !== sessionId(session) || !Number.isSafeInteger(lease.generation)) return null;
  return JSON.stringify([installation,lease.uid,lease.sid,lease.generation]);
}

async function ownWorkspace(client, accountId, activeOnly=false) {
  const query = client.from('rr_lease_operators').select('id,carrier_user_id,workspace_kind')
    .eq('carrier_user_id',accountId).eq('workspace_kind','carrier');
  const {data, error} = await (activeOnly ? query.is('company_archived_at',null) : query).maybeSingle();
  if (error) throw error;
  return data?.carrier_user_id === accountId && data.workspace_kind === 'carrier' ? data.id : null;
}

async function pages(build) {
  const result = [], limit = 160;
  let lastId;
  for (;;) {
    let query = build().order('id',{ascending:true}).limit(limit);
    if (lastId) query = query.gt('id',lastId);
    const {data,error} = await query;
    if (error) throw error;
    if (!Array.isArray(data)) throw Error('MyLoad returned an incomplete result.');
    result.push(...data);
    if (data.length < limit) return result;
    const end = data[data.length-1].id;
    if (!end || end === lastId) throw Error('MyLoad page did not advance.');
    lastId = end;
  }
}

export function isAuditFixture(reference) {
  return /^(?:test|demo|fixture|synthetic)(?:$|[-_: /#])/i.test(String(reference || '').trim())
    || /^RR-POD-LIVE-QA-/i.test(String(reference || '').trim());
}

function sourceDay(value, zone) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  // A zone-less appointment needs the office's review before a calendar day
  // can be assigned, especially near a quarter boundary.
  if (!zone) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:zone}).formatToParts(date);
    const part = key => parts.find(p => p.type === key)?.value;
    return [part('year'),part('month'),part('day')].join('-');
  } catch {return '';}
}

export async function loadOwnerMyLoadAuditSource({accountId,includeAllReady=false}, {getClient=defaultClient, activeAccount=accountOnDevice}={}) {
  const unlinked = {status:'unlinked',loads:[],message:'MyLoad owner workspace is not linked to this signed-in account.'};
  if (!accountId || activeAccount() !== accountId) return unlinked;
  try {
    const client = await getClient();
    if (!client || !await ownerSession(client,accountId,activeAccount)) return unlinked;
    const workspace = await ownWorkspace(client,accountId);
    if (!workspace) return unlinked;
    const loads = (await pages(() => client.from('rr_lease_loads').select(loadFields).eq('operator_id',workspace)))
      .filter(load => load.operator_id===workspace && !isAuditFixture(load.load_number));
    const byLoad = new Map(loads.map(load => [load.id,[]]));
    for (let start=0;start<loads.length;start+=50) {
      const ids=loads.slice(start,start+50).map(load=>load.id);
      const docs=await pages(()=>{
        const query=client.from('rr_lease_documents').select(documentFields).in('load_id',ids).eq('is_ready',true);
        return includeAllReady === true ? query : query.eq('is_current',true);
      });
      for (const doc of docs) {
        if (!doc.is_ready || (includeAllReady !== true && !doc.is_current) || !ids.includes(doc.load_id)) continue;
        byLoad.get(doc.load_id)?.push({id:doc.id,loadId:doc.load_id,name:doc.file_name,type:doc.kind,
          kind:doc.kind,mimeType:doc.mime_type,byteSize:doc.byte_size,source:'MyLoad',
          sha256:doc.sha256,current:doc.is_current===true,revision:doc.revision,createdAt:doc.created_at});
      }
    }
    if (!await ownerSession(client,accountId,activeAccount)) return unlinked;
    return {status:'loaded',message:'Current MyLoad owner-workspace records. Confirm who drove and which truck was used.',
      loads:loads.map(load=>({id:load.id,loadNo:load.load_number,source:'MyLoad',ownershipVerified:false,
        driverId:'',truck:'',broker:load.broker_name,status:load.status,origin:load.pickup_address||'',
        destination:load.delivery_address||'',pickup:sourceDay(load.pickup_at,load.pickup_timezone),
        delivery:load.actual_delivery_date||sourceDay(load.delivery_at,load.delivery_timezone),documents:byLoad.get(load.id)}))};
  } catch {
    return {status:'unavailable',loads:[],message:'MyLoad could not be checked. Reconnect to review the owner workspace.'};
  }
}

// The background reader needs only a bounded list of original references.
// The owner inventory above includes historical revisions for other screens.
const sampleLimit=30;
const sampleTypes=['application/pdf','image/jpeg','image/png','image/webp'];
const freightStates=['assigned','picked_up','delivered','closed'];
const sampleLoadFields='id,operator_id,load_number,load_type,status,cancelled_at';
const sampleFields='id,load_id,kind,sha256,revision,mime_type,byte_size,is_ready,is_current';
function learningLoad(load,workspace) {
  const number=load?.load_number?.trim();
  return number && load.operator_id===workspace && load.load_type==='FREIGHT' &&
    freightStates.includes(load.status) && load.cancelled_at===null &&
    !isAuditFixture(number) && !/^(?:QA|RR-POD-(?:TEST|QA)|TRAINING)(?:$|[-_: /#])/i.test(number);
}

function sampleDescriptor(row) {
  if (!row?.id || !row.load_id || row.is_ready!==true ||
      !(row.kind==='bol' || (row.kind==='pod' && row.is_current===true)) ||
      !/^[a-f0-9]{64}$/.test(row.sha256) || !sampleTypes.includes(row.mime_type) ||
      !Number.isSafeInteger(row.revision) || row.revision<1 ||
      !Number.isSafeInteger(row.byte_size) || row.byte_size<1 || row.byte_size>33554432) return null;
  return {id:row.id,loadId:row.load_id,kind:row.kind,sha256:row.sha256,
    revision:row.revision,mimeType:row.mime_type,byteSize:row.byte_size};
}

// Pickup originals are append-only. The effective pickup filing determines
// whether they remain BOLs after office reclassification, not is_current.
async function pickupBolIds(client,loadId) {
  const {data,error}=await client.rpc('rr_lease_driver_route',{p_load_id:loadId});
  const ids=new Set();
  if (!error && Array.isArray(data)) for (const stop of data) {
    if (stop?.kind!=='pickup' || !Array.isArray(stop.bolFiles)) continue;
    for (const file of stop.bolFiles) {
      if (file?.id && file.original===true && !file.rejected) ids.add(file.id);
    }
  }
  return ids;
}

export async function listLearningSamples({accountId,deferPickupCheck=false}, {getClient=defaultClient,activeAccount=accountOnDevice,getDevice=deviceIdentity}={}) {
  try {
    if (!accountId || activeAccount()!==accountId) return [];
    const client=await getClient();
    async function device() {
      const session=client && await ownerSession(client,accountId,activeAccount);
      return session && await getDevice(session);
    }
    const initial=await device();
    if (!initial) return [];
    const workspace=await ownWorkspace(client,accountId,true);
    if (!workspace || await device()!==initial) return [];
    const {data,error}=await client.from('rr_lease_documents')
      .select(sampleFields+',rr_lease_loads!rr_lease_documents_load_id_fkey!inner('+sampleLoadFields+')')
      .eq('rr_lease_loads.operator_id',workspace).eq('rr_lease_loads.load_type','FREIGHT')
      .in('rr_lease_loads.status',freightStates).is('rr_lease_loads.cancelled_at',null)
      .eq('is_ready',true).in('mime_type',sampleTypes)
      .or('kind.eq.bol,and(kind.eq.pod,is_current.eq.true)')
      .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(sampleLimit);
    if (error || !Array.isArray(data)) return [];
    const candidates=data.slice(0,sampleLimit).filter(row=>row?.load_id===row?.rr_lease_loads?.id &&
      learningLoad(row?.rr_lease_loads,workspace)).map(sampleDescriptor).filter(Boolean);
    // A poller reading one original at a time can defer the pickup RPC.
    // Deferred entries remain untrusted until the learning-only original check.
    const deferred=deferPickupCheck===true;
    const loads=deferred ? [] : [...new Set(candidates.filter(d=>d.kind==='bol').map(d=>d.loadId))];
    const effective=new Map();
    for (let i=0;i<loads.length;i+=3) {
      if (await device()!==initial) return [];
      await Promise.all(loads.slice(i,i+3).map(async id=>{
        effective.set(id,await pickupBolIds(client,id).catch(()=>new Set()));
      }));
    }
    if (await device()!==initial) return [];
    const seen=new Set();
    return candidates.filter(d=>{
      if ((!deferred && d.kind==='bol' && !effective.get(d.loadId)?.has(d.id)) || seen.has(d.sha256)) return false;
      seen.add(d.sha256);
      return true;
    });
  } catch {return [];}
}

export async function readMyLoadAuditOriginal({accountId, document, learning=false}, {getClient=defaultClient, activeAccount=accountOnDevice, getDevice=deviceIdentity, download}={}) {
  const denied='The original is unavailable for this account.';
  if (!accountId || activeAccount()!==accountId || !document?.loadId || !document.id) throw Error(denied);
  const client=await getClient();
  async function device() {
    const session=client && await ownerSession(client,accountId,activeAccount);
    return session && await getDevice(session);
  }
  const initial=await device();
  if (!initial) throw Error(denied);
  const workspace=await ownWorkspace(client,accountId,learning);
  if (!workspace) throw Error(denied);
  const load=await client.from('rr_lease_loads').select(learning ? sampleLoadFields : 'id,operator_id,load_number').eq('id',document.loadId).eq('operator_id',workspace).maybeSingle();
  if (load.error || load.data?.id!==document.loadId || load.data.operator_id!==workspace || isAuditFixture(load.data.load_number)) throw Error(denied);
  const doc=await client.from('rr_lease_documents').select(originalFields).eq('id',document.id).eq('load_id',document.loadId).eq('is_ready',true).maybeSingle();
  const row=doc.data;
  if (doc.error || !row?.is_ready || row.id!==document.id || row.load_id!==document.loadId ||
      (document.sha256!=null && (!/^[a-f0-9]{64}$/i.test(document.sha256) || document.sha256.toLowerCase()!==row.sha256)) ||
      (document.revision!=null && document.revision!==row.revision) ||
      (document.current!=null && document.current!==row.is_current)) throw Error(denied);
  if (learning) {
    const sample=sampleDescriptor(row);
    if (!sample || !learningLoad(load.data,workspace) ||
        Object.keys(sample).some(key=>document[key]!==sample[key]) ||
        (sample.kind==='bol' && !(await pickupBolIds(client,sample.loadId)).has(sample.id))) throw Error(denied);
  }
  const loader=download || (await import('../../../../app/operator/portalData.js')).loadOriginal;
  if (await device()!==initial) throw Error(denied);
  const blob=await loader(client,row);
  if (await device()!==initial) throw Error(denied);
  return blob;
}
