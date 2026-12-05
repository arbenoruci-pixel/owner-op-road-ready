// Read in the signed-in owner's RoadReady session. RLS still applies to every
// row and original. A carrier membership establishes custody, not who drove.
const loadFields = 'id,operator_id,load_number,broker_name,status,pickup_at,pickup_timezone,delivery_at,delivery_timezone,actual_delivery_date,pickup_address,delivery_address';
const documentFields = 'id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,chunk_count,is_ready,is_current,revision';

function accountOnDevice() {
  return typeof window === 'undefined' ? '' : window.localStorage.getItem('owner-op-account-data-owner-v1');
}

async function defaultClient() {
  const {cloudClient} = await import('../../../../lib/owner-op-cloud/client.js');
  return cloudClient();
}

async function ownWorkspace(client, accountId) {
  if (!client || !accountId) return null;
  const {data: auth, error: authError} = await client.auth.getSession();
  if (authError) throw authError;
  if (auth?.session?.user?.id !== accountId) return null;
  const {data, error} = await client.from('rr_lease_operators').select('id,carrier_user_id,workspace_kind')
    .eq('carrier_user_id',accountId).eq('workspace_kind','carrier').maybeSingle();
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

export async function loadOwnerMyLoadAuditSource({accountId}, {getClient=defaultClient, activeAccount=accountOnDevice}={}) {
  const unlinked = {status:'unlinked',loads:[],message:'MyLoad owner workspace is not linked to this signed-in account.'};
  if (!accountId || activeAccount() !== accountId) return unlinked;
  try {
    const client = await getClient();
    const workspace = await ownWorkspace(client,accountId);
    if (!workspace) return unlinked;
    const loads = (await pages(() => client.from('rr_lease_loads').select(loadFields).eq('operator_id',workspace)))
      .filter(load => load.operator_id===workspace && !isAuditFixture(load.load_number));
    const byLoad = new Map(loads.map(load => [load.id,[]]));
    for (let start=0;start<loads.length;start+=50) {
      const ids=loads.slice(start,start+50).map(load=>load.id);
      const docs=await pages(()=>client.from('rr_lease_documents').select(documentFields)
        .in('load_id',ids).eq('is_ready',true).eq('is_current',true));
      for (const doc of docs) {
        if (!doc.is_ready || !doc.is_current) continue;
        byLoad.get(doc.load_id)?.push({id:doc.id,loadId:doc.load_id,name:doc.file_name,type:doc.kind,
          kind:doc.kind,mimeType:doc.mime_type,byteSize:doc.byte_size,source:'MyLoad'});
      }
    }
    if (activeAccount() !== accountId || (await client.auth.getSession()).data?.session?.user?.id !== accountId) return unlinked;
    return {status:'loaded',message:'Current MyLoad owner-workspace records. Confirm who drove and which truck was used.',
      loads:loads.map(load=>({id:load.id,loadNo:load.load_number,source:'MyLoad',ownershipVerified:false,
        driverId:'',truck:'',broker:load.broker_name,status:load.status,origin:load.pickup_address||'',
        destination:load.delivery_address||'',pickup:sourceDay(load.pickup_at,load.pickup_timezone),
        delivery:load.actual_delivery_date||sourceDay(load.delivery_at,load.delivery_timezone),documents:byLoad.get(load.id)}))};
  } catch {
    return {status:'unavailable',loads:[],message:'MyLoad could not be checked. Reconnect to review the owner workspace.'};
  }
}

export async function readMyLoadAuditOriginal({accountId, document}, {getClient=defaultClient, activeAccount=accountOnDevice, download}={}) {
  const denied='The original is unavailable for this account.';
  if (!accountId || activeAccount()!==accountId || !document?.loadId || !document.id) throw Error(denied);
  const client=await getClient(), workspace=await ownWorkspace(client,accountId);
  if (!workspace) throw Error(denied);
  const load=await client.from('rr_lease_loads').select('id,operator_id').eq('id',document.loadId).eq('operator_id',workspace).maybeSingle();
  if (load.error || load.data?.operator_id!==workspace) throw Error(denied);
  const doc=await client.from('rr_lease_documents').select(documentFields).eq('id',document.id).eq('load_id',document.loadId).eq('is_ready',true).maybeSingle();
  if (doc.error || !doc.data?.is_ready || doc.data.load_id!==document.loadId) throw Error(denied);
  const loader=download || (await import('../../../../app/operator/portalData.js')).loadOriginal;
  const blob=await loader(client,doc.data);
  if (activeAccount()!==accountId || (await client.auth.getSession()).data?.session?.user?.id!==accountId) throw Error(denied);
  return blob;
}
