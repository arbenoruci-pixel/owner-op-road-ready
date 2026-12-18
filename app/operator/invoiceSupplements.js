// The server selects same-load supplemental paperwork. Cargo photos stay in
// the load folder; supplementary PODs never replace reviewed delivery coverage.
export async function readInvoiceSupplements(client,loadId){
  const {data,error}=await client.rpc('rr_company_invoice_supplements',{p_load_id:loadId});
  if(error||!Array.isArray(data)||data.some(d=>d.load_id!==loadId||d.kind!=='supporting'||d.invoice_supplement!==true))
    throw Error('Could not check additional paperwork. Refresh before sending.');
  return data;
}

export function mergeInvoiceSupplements(documents,supplements){
  const byId=new Map(documents.map(d=>[d.id,d]));
  for(const doc of supplements)byId.set(doc.id,doc);
  return [...byId.values()];
}
