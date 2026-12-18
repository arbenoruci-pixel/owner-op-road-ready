// These origins are shared per freight assignment. Odometer readings stay local.
export function validOriginZip(value) {
  return typeof value==='string' && /^\d{5}$/.test(value) && value!=='00000';
}

export function originForLoad(rows,load) {
  const row=rows?.get(load.id);
  return row && (row.pickup_address??null)===(load.pickup_address??null) && validOriginZip(row.empty_from_zip)
    ? row.empty_from_zip : null;
}

export function mergeOrigins(rows,confirmed) {
  const map=new Map(rows.map(row=>[row.load_id,row]));
  for(const [id,row] of confirmed || []) {
    const seen=map.get(id);
    if(!seen || Date.parse(row.changed_at)>Date.parse(seen.changed_at))map.set(id,row);
  }
  return map;
}

export async function saveOrigin(client,load,zip,expectedZip) {
  if(zip!==null && !validOriginZip(zip))throw Error('Enter a five-digit ZIP.');
  const {data,error}=await client.rpc('rr_set_empty_from_zip',{
    p_load_id:load.id,p_operator_id:load.operator_id,p_pickup_address:load.pickup_address??null,
    p_zip:zip,p_expected_zip:expectedZip,
  });
  if(error?.code==='40001')throw Error('The starting ZIP changed on another device. Close this window and reopen it to review.');
  if(error?.code==='42501')throw Error('This assignment changed or access is unavailable. Refresh the load.');
  if(error || !data || data.load_id!==load.id || data.empty_from_zip!==zip ||
    (data.pickup_address??null)!==(load.pickup_address??null) || !Number.isFinite(Date.parse(data.changed_at)))
    throw Error('Could not confirm the ZIP. Check your connection and try again.');
  return data;
}
