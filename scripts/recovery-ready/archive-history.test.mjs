import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {archiveEvidenceReady,protectAppliedAudit,retainConfirmedAudits} from '../../lib/owner-op-cloud/recoveryArchiveHistory.js';
import {encode} from '../../lib/owner-op-cloud/accountFilesV110455.js';
import {recordsFrom,resolveConflict,workingRecord} from '../../lib/owner-op-cloud/accountCoreV110455.js';

globalThis.crypto??=webcrypto;
const uid='22222222-2222-4222-8222-222222222222',day='2025-08-01',second='2025-08-02',other='2025-08-03';
const historyKey=JSON.stringify(['state','logbookEditHistoryByDay']);
const existing={kind:'edit',editedAt:'2025-08-01T12:45:00Z'},localOnly={kind:'insert',editedAt:'2025-08-02T01:00:00Z'};
const archiveOnly={uid,generation:4,archive:true,records:false};
const signatures={[day]:null,[second]:null};
const dayKey=JSON.stringify(['day','driver_primary',day]);
const materialized=p=>readFileSync('lib/owner-op-cloud/'+p,'utf8');

test('selectively validates chunked prior audits by their bytes and accepts complete ordered phone supersets',async()=>{
 const attachments=new Map();
 const storage={async upload(path,data){attachments.set(path,data);return {};},async download(path){return {data:new Blob([attachments.get(path)])};}};
 const attested={...existing,original:'signed'.repeat(16000)};
 const encoded=await encode(attested,{storage,uid,known:new Set()});
 const base={uid,revision:2,remoteRecords:{[historyKey]:{[day]:[encoded]},[dayKey]:{}}};
 const book={logbookEditHistoryByDay:{[day]:[localOnly,attested]}};
 const ready=()=>archiveEvidenceReady(base,{uid},archiveOnly,book,{signatures});
 assert.equal(await ready(),true);
 book.logbookEditHistoryByDay[day][1]={...attested,original:attested.original.slice(0,-1)+'X'};
 assert.equal(await ready(),false);
 assert.equal(await archiveEvidenceReady({uid,revision:2,records:{}},{uid},archiveOnly,book,{signatures}),false);
 const opaque={...base,remoteRecords:{[historyKey]:encoded.original,[dayKey]:{}}};
 assert.equal(await archiveEvidenceReady(opaque,{uid},archiveOnly,book,{signatures}),false);
});

test('multiple historical and exact corrections protect their audit days across the remaining archive receive',async()=>{
 let row={key:'handoff',value:{...archiveOnly}};
 const db={sync_meta:{get:async()=>structuredClone(row),put:async update=>{row=structuredClone(update);}}};
 const local={[day]:[existing,localOnly],[other]:[{old:true}]},remote={[day]:[existing],[other]:[{current:true}]};
 const base={uid,revision:4,remoteRecords:{[historyKey]:remote,[dayKey]:{}}};
 for(let i=0;i<21;i++){
   const exact=i>=18,id='job-'+i;
   const manifest={version:exact?2:1,signatures,day};
   assert.equal(await archiveEvidenceReady(base,{uid},row.value,{logbookEditHistoryByDay:local},manifest),true);
   if(exact)local[day].push({kind:'edit',source:'authorized_manual_correction',manualCorrectionRequest:id});
   await protectAppliedAudit(db,'handoff',manifest,id);
 }
 const historyRow={id:'confirmed_duty_example',source:'driver_confirmed_duty_continuation'};
 const books=recordsFrom({state:{eventsByDay:{[day]:[historyRow]},logbookEditHistoryByDay:local}});
 assert.equal(workingRecord(dayKey),true);assert.equal(workingRecord(historyKey),false);
 const next={records:{[dayKey]:books[dayKey],[historyKey]:remote},conflicts:[]};
 const result=retainConfirmedAudits(next,books,row.value);
 assert.deepEqual(result.records[dayKey],books[dayKey]);assert.equal(result.records[dayKey].eventsByDay[0].source,historyRow.source);
 assert.deepEqual(result.records[historyKey][day],local[day]);assert.deepEqual(result.records[historyKey][other],remote[other]);
 assert.deepEqual(result.conflicts,[]);assert.deepEqual(row.value.confirmedHistoryDays,[day,second]);
 assert.equal(row.value.confirmedAuditEntries.length,3);
 assert.deepEqual(retainConfirmedAudits(result,books,row.value),result);
});

test('incompatible histories require explicit per-day review while compatible dates and unrelated archive data survive either choice',()=>{
 const protectedEntry={source:'authorized_manual_correction',manualCorrectionRequest:'test'};
 const local={[historyKey]:{[day]:[existing,protectedEntry],[second]:[existing,localOnly]}};
 const changed={source:'authorized_manual_correction',manualCorrectionRequest:'test',reason:'different'};
 const remote={[historyKey]:{[day]:[existing,changed],[second]:[existing],[other]:[localOnly]}};
 const journal={...archiveOnly,confirmedAuditEntries:[{id:'test',day}],confirmedHistoryDays:[day,second]};
 const result=retainConfirmedAudits({records:remote,conflicts:[]},local,journal);
 assert.equal(result.conflicts.length,1);assert.equal(result.conflicts[0].memberId,day);
 for(const side of ['local','remote']){
   const records=structuredClone(result.records);resolveConflict(records,result.conflicts[0],side);
   assert.deepEqual(records[historyKey][day],(side==='local'?local:remote)[historyKey][day]);
   assert.deepEqual(records[historyKey][second],local[historyKey][second]);
   assert.deepEqual(records[historyKey][other],remote[historyKey][other]);
 }
 assert.throws(()=>retainConfirmedAudits({records:remote,conflicts:[]},{},journal),/history differs/);
});

test('the archive-only handoff spans the actual normal sync merge and correction transaction',()=>{
 const delivery=materialized('confirmedDutyDelivery.js'),sync=materialized('accountSyncV110455.js');
 assert.match(delivery,/if\(transfer\?\.archive===true\)[\s\S]*?await archiveEvidenceReady[\s\S]*?const plan=/);
 assert.match(delivery,/await db\.transaction[\s\S]*?await protectAppliedAudit[\s\S]*?await queueDayChanges[\s\S]*?await db\.app_snapshots\.put/);
 assert.match(sync,/else if\(receivingArchive\)[\s\S]*?merge=retainConfirmedAudits\(merge,local\.encoded,handoff\)/);
});
