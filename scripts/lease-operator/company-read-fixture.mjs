import assert from 'node:assert/strict';

// Synthetic owner dashboard reads. Handle only exact RPCs and arguments so
// mutations and cross-driver reads still reach the fixture's rejection path.
const status={
  rr_company_rate_mail_inbox:{enabled:false,total:0,files:[],pendingMessages:0},
  rr_company_broker_watch_status:{owner:false,enabled:false},
  rr_company_health_status:{issues:[],openCount:0,verifiedRecoveries:0,lastScan:null},
  rr_company_ai_control_status:{provisioned:false,enabled:false},
};
export function companyRead(req,url,{operatorId,loadId,owner=true}={}){
  if(req.method()!=='POST'||!url.hostname.endsWith('.supabase.co'))return;
  const name=url.pathname.split('/').at(-1);
  if(url.pathname!=='/rest/v1/rpc/'+name)return;
  if(owner&&Object.hasOwn(status,name)){
    assert.deepEqual(req.postDataJSON(),{});
    return status[name];
  }
  if(loadId&&name==='rr_company_broker_mail_routes'){
    assert.deepEqual(req.postDataJSON(),{p_load_id:loadId});
    return {watchEnabled:false,brokerEmail:null,settings:{},stale:false};
  }
  if(operatorId&&name==='rr_lease_week_work_index'){
    assert.deepEqual(req.postDataJSON(),{p_operator_id:operatorId});
    return [];
  }
  if(operatorId&&owner&&name==='rr_lease_week_load_preview'){
    const args=req.postDataJSON();
    assert.match(args.p_week,/^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(args,{p_operator_id:operatorId,p_week:args.p_week});
    return [];
  }
}

// Driver-side startup and offline prefetch in the two-profile fixtures.
export async function driverReads({req,url,route,stops}){
  const operatorId='00000000-0000-4000-8000-000000000002';
  const loadId='00000000-0000-4000-8000-000000000003';
  if(!url.hostname.endsWith('.supabase.co'))return false;
  let json=[];
  if(req.method()==='POST'&&url.pathname==='/rest/v1/rpc/rr_broker_driver_requirements_for_load'){
    assert.deepEqual(req.postDataJSON(),{p_load_id:loadId});
  }else if(req.method()==='POST'&&url.pathname==='/rest/v1/rpc/rr_pickup_mail_status'){
    assert.deepEqual(req.postDataJSON(),{p_load_id:loadId,p_stop_key:stops[0].key});
    json={status:'none'};
  }else if(req.method()==='POST'&&url.pathname==='/rest/v1/rpc/rr_lease_maintenance_receipt_history'){
    assert.deepEqual(req.postDataJSON(),{p_operator_id:operatorId});
  }else if(req.method()==='GET'&&['rr_lease_wallet_documents','rr_lease_wallet_requirements','rr_lease_settlement_totals',
      'rr_lease_settlements','rr_lease_adjustments'].some(name=>url.pathname==='/rest/v1/'+name)){
    assert.equal(url.searchParams.get('operator_id'),'eq.'+operatorId);
    assert.equal(url.searchParams.get('limit'),'200');
  }else return false;
  await route.fulfill({json});
  return true;
}
