// Deterministic read-only operations advice. No recipient, payment or workflow grants.
const p=(risk,action,alternative,proof)=>Object.freeze({risk,action,alternative,proof});
export const OPERATIONS_PLAYBOOKS=Object.freeze({
 active_billed:p('Duplicate billing or incorrect dispatch status','Check remaining stops and the final POD against the recorded invoice before changing the load status.','If delivery is incomplete, keep the remaining stops open and verify why the invoice was submitted.','The same invoice on a delivered or closed load. Billing alone never closes a trip.'),
 ratecon_missing:p('Missing contract evidence','Open the current RateCon inbox and verify the original for this exact load.','If the broker sent a revision, compare it with the saved original before importing.','Current ready RateCon linked to this load.'),
 temperature_conflict:p('Cargo claim or rejection','Dispatch: compare the current original RateCon and BOL, record the actual readings and request written clarification.','If unresolved, escalate through verified dispatch/broker contacts before any change.','Written resolution and actual reefer evidence. The reported conflict is never automatic authority.'),
 appointment_review:p('Appointment or service risk','Verify actual driver position, current appointment and safe feasible ETA; ask the assigned driver when safely stopped.','If the appointment cannot be met safely, propose a revised time to the verified broker.','Exact stop check-in or completion; a scheduled time is not actual arrival.'),
 detention_contact:p('Missed notice or accessorial evidence','Check the existing detention timer and actual check-in, preserve written communication and notify dispatch.','If the notice is already sent, reconcile its receipt; if timing is unclear, review the current RateCon.','Recorded broker contact. The timer is not proof of entitlement.'),
 broker_task_unconfirmed:p('Missed broker task','Review the current stop and the assigned driver requirement; ask for confirmation if still pending.','If the facility restricts the task or it was already completed, reconcile the original evidence.','Driver-reported confirmation on this exact requirement; document proof may still need review.'),
 clearance_pending:p('Departure without required clearance','Review the broker clearance requirement and existing approval; notify dispatch.','If no response, request written release from the verified broker. Never bypass clearance.','Exact stop clearance recorded.'),
 stop_finish_pending:p('Stalled workflow','Check the saved handling step and current stop paperwork. Use the existing workflow to finish only after all requirements are verified.','If the driver already completed it, reconcile the saved command. Do not resend documents.','Exact stop completion.'),
 bol_unlinked:p('Missing stop-linked pickup evidence','Check the original BOL and current stop association, including any legacy file or pending upload.','If already captured, link the verified original rather than asking for a duplicate.','Ready, current BOL linked to this exact stop.'),
 pod_unlinked:p('Missing stop-linked delivery evidence','Check the signed receiver paperwork and exact delivery-stop association.','If the POD is already stored at load level or upload is pending, verify and reconcile it first.','Ready, current POD linked to this exact stop.'),
 lumper_unapproved:p('Unreimbursed or double-billed expense','Verify the carrier-paid receipt and use the existing revised-rate approval process for the current manifest.','If already included in the rate, confirm that treatment; never add the fee twice.','Current approved lumper manifest covering the receipt(s).'),
 invoice_not_submitted:p('Unbilled freight','Open the existing invoice workflow; verify current RateCon, all required PODs, carrier and broker data and accessorials.','If sent outside MyLoad, reconcile the original submission before creating another packet.','Recorded submission for this load, independent of recipient acknowledgment or funding.'),
 factor_receipt_pending:p('Unverified delivery or duplicate billing risk','Check the current FirstLine acknowledgment, original invoice and provider receipt.','If a bounce or dispute exists, reconcile that exact submission before an authorized resend.','Matched current FirstLine acknowledgment; payment requires separate proof.'),
 payment_deadline:p('Driver payout overdue','Review the driver settlement linked to this load and its receipt-based payout deadline. Verify the actual bank payment, reference and issued settlement balance.','If the driver was paid outside MyLoad, reconcile that exact payment through the existing settlement workflow. Factor funding remains separate.','The exact driver settlement marked paid with a bank reference, actual payment date and amount matching its immutable issued balance.')
});
const fallback=p('Unknown evidence','Review the original source and current authorized workflow.','Escalate to the office before any action.','Current positive evidence.');
export const operationsPlaybook=code=>Object.hasOwn(OPERATIONS_PLAYBOOKS,code)?OPERATIONS_PLAYBOOKS[code]:fallback;
export const usableCents=value=>Number.isSafeInteger(value)&&value>=0?value:null;
export function operationsMoney(issues){
 const rows=Array.isArray(issues)?issues:[];
 const result={invoice_not_submitted:{count:0,cents:0,unknown:0},lumper_unapproved:{count:0,cents:0,unknown:0},payment_deadline:{count:0,cents:0,unknown:0}};
 const seen=new Set();
 for(const item of rows){
  if(!item||!Object.hasOwn(result,item.rule_code)||typeof item.load_id!=='string')continue;
  const key=item.rule_code+':'+item.load_id;
  if(seen.has(key))continue;
  seen.add(key);const b=result[item.rule_code],c=usableCents(item.amount_cents);b.count++;
  if(c===null||!Number.isSafeInteger(b.cents+c))b.unknown++;else b.cents+=c;
 }
 return result;
}
export function operationsCaseKey(item){return JSON.stringify([item.load_id,item.operator_id,item.rule_code,item.source_key,item.version]);}
export const validOperationsStatus=x=>Boolean(x&&x.mode==='shadow'&&Array.isArray(x.issues)&&Array.isArray(x.rules)&&Array.isArray(x.loads)&&Array.isArray(x.history)&&typeof x.loadsChecked==='number'&&typeof x.issuesCount==='number');
export const billingStage=state=>({funded_verified:'Verified funding',paid_recorded:'Paid recorded by office',submitted:'Submission recorded',claim_pending:'Claim needs review',not_submitted:'No recorded submission'})[state]||'Unverified';
