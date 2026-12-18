import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {invoiceSteps,completedDeliveryDay,oneTapInvoiceReady,finalProofsMatch} from '../../app/operator/invoiceSteps.js';
const podId='ac5a3abf-d601-460b-9b73-99957ae828b0';
const terminal=[
 {kind:'pickup',number:1,doneAt:'2026-12-10T16:54:24Z',zone:'America/New_York',pods:[]},
 {kind:'delivery',number:1,terminalWorkflow:true,doneAt:'2026-12-11T22:55:59Z',zone:'America/Indiana/Indianapolis',pods:[{id:podId}]},
];
const pending={
 gross_cents:200000,load_number:'70299718',broker_name:'Echo Global Logistics',
 deliveries:{total:null,covered:[]},
 notifications:[{document_id:podId,file_name:'POD-70299718-Delivery-2026-12-11.pdf',review_status:'PENDING',sha256:'a'.repeat(64)}],
 blocking_reasons:['Review the pending driver POD','Approve the final delivery POD','Confirm all delivery stops and the actual delivery date'],
};
test('one-delivery signed POD is routed to one review action using verified stop completion',()=>{
 const model=invoiceSteps(pending,terminal);
 const day=completedDeliveryDay(terminal,new Date('2026-12-12T03:00:00Z'));
 assert.equal(day,'2026-12-11');
 assert.equal(model.total,1);
 assert.equal(model.nextFile.document_id,podId);
 assert.equal(oneTapInvoiceReady(model,day),true);
});
test('no shortcut when delivery unfinished, proof count ambiguous, or rate unverified',()=>{
 const stopped=[terminal[0],{...terminal[1],doneAt:null}];
 assert.equal(oneTapInvoiceReady(invoiceSteps(pending,stopped),completedDeliveryDay(stopped)),false);
 const extras={...pending,notifications:[...pending.notifications,{document_id:'extra',review_status:'PENDING'}]};
 assert.equal(oneTapInvoiceReady(invoiceSteps(extras,terminal),'2026-12-11'),false);
 const conflict={...pending,deliveries:{total:2,covered:[]}};
 assert.equal(oneTapInvoiceReady(invoiceSteps(conflict,terminal),'2026-12-11'),false);
 const rate={...pending,gross_cents:null};
 assert.equal(oneTapInvoiceReady(invoiceSteps(rate,terminal),'2026-12-11'),false);
});
test('a confirmed original and delivery coverage remain necessary for final billing',()=>{
 const approved={...pending,notifications:[{...pending.notifications[0],review_status:'APPROVED',verified_for_billing:true}],
   deliveries:{total:1,covered:[{delivery:1,document_id:podId}]},
   blocking_reasons:['Confirm all delivery stops and the actual delivery date']};
 const load={final_pod_id:podId};
 assert.equal(finalProofsMatch(approved,load,terminal),true);
 assert.equal(finalProofsMatch(approved,load,[terminal[0],{...terminal[1],doneAt:null}]),false);
});
test('approval runs only on a user click and retains exact server validations',()=>{
 const source=fs.readFileSync(new URL('../../app/operator/InvoiceReview.jsx',import.meta.url),'utf8');
 assert.match(source,/reviewAction=/);
 assert.match(source,/onClick=\{approveOneTapPod\}/);
 assert.match(source,/rpc\(client,podApprovalRpc\(doc\)/);
 assert.match(source,/finishApproved\(approval\)/);
 assert.match(source,/sameSource\(now\)/);
 assert.match(source,/POD approval was not confirmed/);
});
