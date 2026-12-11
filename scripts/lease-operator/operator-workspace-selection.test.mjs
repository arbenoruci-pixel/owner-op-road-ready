import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseOperatorWorkspace} from '../../app/operator/operatorWorkspaceSelection.js';

const userId='owner-a';
const first={id:'driver-first',workspace_kind:'leased',carrier_user_id:userId,driver_user_id:'driver-a'};
const second={id:'driver-second',workspace_kind:'leased',carrier_user_id:userId,driver_user_id:'driver-b'};
const own={id:'owner-workspace',workspace_kind:'carrier',carrier_user_id:userId};
const membership={userId,operators:[first,second,own]};
const saved=(operatorId,savedAt=100)=>({operatorId,snapshotCount:1,fileCount:0,savedAt});

test('cold owner workspace selection does not follow the server membership order',()=>{
  assert.equal(chooseOperatorWorkspace(membership,{preferSaved:true,workspaces:[saved(own.id)]}),own.id);
  assert.equal(chooseOperatorWorkspace(membership),own.id);
  assert.equal(chooseOperatorWorkspace({...membership,operators:[second,own,first]}),own.id);
});

test('a valid last selected workspace with saved information survives a cold restart',()=>{
  assert.equal(chooseOperatorWorkspace(membership,{preferSaved:true,selectedOperatorId:second.id,
    workspaces:[saved(own.id,200),saved(second.id)]}),second.id);
});

test('an empty remembered driver yields to own saved information, then another saved workspace',()=>{
  assert.equal(chooseOperatorWorkspace(membership,{preferSaved:true,selectedOperatorId:first.id,
    workspaces:[saved(own.id)]}),own.id);
  assert.equal(chooseOperatorWorkspace(membership,{preferSaved:true,selectedOperatorId:first.id,
    workspaces:[saved(second.id)]}),second.id);
});

test('explicit authorized selection keeps priority even when its saved information is empty',()=>{
  assert.equal(chooseOperatorWorkspace(membership,{requestedId:first.id,preferSaved:true,
    selectedOperatorId:own.id,workspaces:[saved(own.id)]}),first.id);
});

test('workspace preferences cannot select another account or an unknown membership',()=>{
  const foreign={id:'foreign-workspace',workspace_kind:'carrier',carrier_user_id:'owner-b'};
  assert.equal(chooseOperatorWorkspace({...membership,operators:[foreign,...membership.operators]},
    {requestedId:foreign.id,selectedOperatorId:foreign.id,preferSaved:true,workspaces:[saved(foreign.id)]}),own.id);
  assert.equal(chooseOperatorWorkspace({operators:[{id:'missing-user',workspace_kind:'carrier'}]}),'');
  assert.equal(chooseOperatorWorkspace({userId,operators:[null,{workspace_kind:'carrier',carrier_user_id:userId}]}),'');
});

test('driver own workspace is selected; ambiguous empty carrier previews require a choice',()=>{
  assert.equal(chooseOperatorWorkspace({userId:'driver-b',operators:[first,second]}),second.id);
  assert.equal(chooseOperatorWorkspace({userId,operators:[first,second]},{preferSaved:true}),'');
  assert.equal(chooseOperatorWorkspace({userId,operators:[first]}),first.id);
});
