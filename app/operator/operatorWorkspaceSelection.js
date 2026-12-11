// The offline entry may open before React has restored an online selection.
// Only this account's already verified memberships are eligible here.
export function chooseOperatorWorkspace(membership,{requestedId='',selectedOperatorId='',workspaces=[],preferSaved=false}={}) {
  const userId=membership?.userId;
  if(typeof userId!=='string'||!userId)return '';
  const operators=(Array.isArray(membership?.operators)?membership.operators:[]).filter(operator=>typeof operator?.id==='string'&&operator.id&&['carrier','leased'].includes(operator.workspace_kind)&&
    (operator.carrier_user_id===userId||operator.driver_user_id===userId));
  const allowed=new Set(operators.map(operator=>operator.id));
  if(allowed.has(requestedId))return requestedId;
  const preferred=allowed.has(selectedOperatorId)?selectedOperatorId:'';
  const own=operators.find(operator=>operator.workspace_kind==='carrier'&&operator.carrier_user_id===userId)?.id ||
    operators.find(operator=>operator.driver_user_id===userId)?.id || '';
  if(preferSaved){
    const saved=workspaces.filter(row=>allowed.has(row.operatorId)&&(row.snapshotCount>0||row.fileCount>0))
      .sort((a,b)=>(b.savedAt||0)-(a.savedAt||0));
    const hasSaved=id=>saved.some(row=>row.operatorId===id);
    if(preferred&&hasSaved(preferred))return preferred;
    if(own&&hasSaved(own))return own;
    if(saved.length)return saved[0].operatorId;
  }
  return preferred || own || (operators.length===1?operators[0].id:'');
}
