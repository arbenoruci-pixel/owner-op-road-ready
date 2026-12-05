import test from 'node:test';
import assert from 'node:assert/strict';
import {auditCandidates} from './truckAuditCandidates.js';

test('suggests only evidence connected to the selected unit, without promoting it to a review',()=>{
  const attached={id:'paper',kind:'bol',source:'MyLoad',loadId:'load-1',name:'signed.pdf'};
  const selectedFuel={local_id:'receipt-228',client_document_id:'file-228',original_file_name:'Fuel receipt'};
  const inventory={loads:[{id:'load-1',documents:[attached,attached,{type:'invoice',id:'office'}]}],fuel:[{documentId:'receipt-228'}],mileage:[{sourceDocumentId:'miles-228'}]};
  const result=auditCandidates({inventory,distance:{days:[]},documents:[selectedFuel,{local_id:'receipt-other',client_document_id:'file-other'}, {local_id:'miles-228',client_document_id:'miles-file'}]});
  assert.deepEqual(result['dot-support'].originals.map(row=>row.document),[attached]);
  assert.deepEqual(result['ifta-fuel'].originals.map(row=>row.document),[selectedFuel]);
  assert.deepEqual(result['irp-totals'].originals.map(row=>row.document.local_id),['miles-228']);
  assert.equal(result['dot-rods'],undefined);
  assert.equal(result['ifta-fuel'].status,undefined);
});

test('wallet candidates respect actual truck, period, trailers and unknown fields; expired or ambiguous originals never become proof',async()=>{
  const {walletCandidateFile}=await import('./truckAuditCandidates.js');
  const encoded='data:application/pdf;base64,JVBERi1tYW51YWw=';
  const own={unit:'228',present:true,attachmentDataUrl:encoded,attachmentName:'cab.pdf',expiresOn:'2027-06-30'};
  const args={inventory:{loads:[],fuel:[],mileage:[]},distance:{days:[]},documents:[],truck:'228',accountId:'mine',period:{start:'2026-10-01',end:'2026-12-31'},wallet:{documents:{
    irp_cab_card:own,truck_registration:{...own,unit:'999'},trailer_annual_inspection:own,
    truck_annual_inspection:{...own,expiresOn:'',inspectionDate:'',attachmentName:'annual.pdf',previousVersions:[{...own,expiresOn:'2025-11-13'},{...own,workspaceId:'other'},{...own,unit:'',truckNumber:''}]},
  }},business:{maintenance:[{date:'2026-11-03',unit:'228'},{date:'2026-12-04'},{date:'2026-10-01',unit:'999'},{date:'2026-11-04',unit:'228',assetType:'trailer'}, {date:'2026-01-01',unit:'228'}]}};
  const findings=auditCandidates(args);
  assert.equal(findings['irp-cab'].originals.length,1); assert.match(findings['irp-cab'].walletNotes.join(' '),/2027-06-30/);
  assert.equal(findings['dot-inspection'].originals.length,1);
  assert.match(findings['dot-inspection'].walletNotes.join(' '),/dates need review/);
  assert.match(findings['dot-inspection'].walletNotes.join(' '),/expired 2025-11-13/);
  assert.match(findings['dot-inspection'].walletNotes.join(' '),/no confirmed unit/);
  assert.match(findings['dot-maintenance'].detail,/1 dated maintenance record explicitly linked/);
  assert.match(findings['dot-maintenance'].attributionNote,/unconfirmed unit/);
  assert.equal(findings['irp-cab'].status,undefined);
  assert.equal(await walletCandidateFile(findings['irp-cab'].originals[0].document).text(),'%PDF-manual');
  assert.equal(auditCandidates({...args,accountId:''})['irp-cab'],undefined);
  assert.equal(auditCandidates({...args,truck:'16'})['irp-cab'],undefined);
});
