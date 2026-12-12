// Presentation order only. Keep the original server cursor order intact so
// paging continues with the last ID from the unmodified fetched page.
const when=value=>{
  const t=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(t)?t:0;
};
export function newestInvoiceFirst(drafts=[]){
  return [...drafts].sort((a,b)=>
    when(b.updated_at)-when(a.updated_at)||
    String(b.load_number||'').localeCompare(String(a.load_number||''))||
    String(b.load_id||'').localeCompare(String(a.load_id||'')));
}
