import test from 'node:test';
import assert from 'node:assert/strict';
import {stopEmailCoverage} from '../../app/operator/stopEmailCoverage.js';
import {companyToday} from '../../app/operator/companyToday.js';
import {stopEssentials} from '../../app/operator/stopEssentials.js';

test('later accepted resend clears only the returned documents it covers',()=>{
  const earlier={id:'a',documentIds:['1','2'],submittedAt:'2026-12-11T10:00:00Z',returnedAt:'2026-12-11T10:05:00Z'};
  const later={id:'b',documentIds:['1'],submittedAt:'2026-12-11T10:15:00Z'};
  const partial=stopEmailCoverage(['1','2'],[later,earlier]);
  assert.deepEqual(partial.returned,['2']);assert.equal(partial.complete,false);
  assert.equal(stopEmailCoverage(['1','2'],[earlier,{...later,documentIds:['1','2']}]).complete,true);
  assert.equal(stopEmailCoverage(['1'],[{...earlier,documentIds:['different']}]).complete,false);
});
test('office sees an exact completion blocker and permitted actor for an unfinished pickup',()=>{
  const time='2026-12-11T10:00:00Z',stop={key:'pickup',kind:'pickup',number:1,place:'Demo shipper',arrivedAt:time,
    terminalWorkflow:true,terminalProgress:{checkedInAt:time,handledAt:time},bolFiles:[{id:'bol'}]};
  const data={operators:[{id:'operator',driver_name:'Demo driver'}],loads:[{id:'load',operator_id:'operator',load_number:'123',
    broker_name:'Demo',load_type:'FREIGHT',billing_channel:'AMAZON_DIRECT',status:'assigned',pickup_at:time}],
    routes:{load:[stop,{key:'drop',kind:'delivery',number:1,pods:[]}]},
    stopWorkflows:{load:{pickup:{kind:'pickup',office:true,checkedIn:time,handled:time,fileState:'ready',fileCount:4,
      hasRequiredFile:true,mailStatus:'accepted',reviewed:true,step:4}}}};
  const [issue]=companyToday(data,Date.parse(time)).issues;
  assert.equal(issue.kind,'stop-workflow:pickup');assert.equal(issue.action,'Confirm pickup for driver');
  assert.equal(issue.owner,'Office');assert.equal(issue.stopKey,'pickup');
  data.stopWorkflows.load.pickup.needsClearance=true;
  const [release]=companyToday(data,Date.parse(time)).issues;
  assert.equal(release.owner,'Driver');assert.equal(release.title,'Waiting for broker release');
});
test('instruction highlights retain exact source text and prioritize the current phase',()=>{
  const items=[{body:'Use gate 4 for check-in.'},{body:'Send the signed POD before leaving.'},{body:'Maintain temperature 34 F continuous.'}];
  const before=stopEssentials(items,{}),after=stopEssentials(items,{terminalProgress:{handledAt:'saved'}});
  assert.equal(before[0].text,items[0].body);
  assert.equal(after[0].text,items[1].body);
  assert.ok(after.every(row=>items.some(item=>item.body===row.text)));
  assert.equal(stopEssentials([{body:'Some other stop.'}],{}).length,0);
});
