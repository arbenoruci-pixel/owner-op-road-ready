// Advisory, deterministic recovery actions. No model-generated execution.
export const HEALTH_MODULES=Object.freeze({
  invoice_delivery:'Invoice delivery',invoice_bounce:'Invoice bounce',
  pickup_mail:'Pickup paperwork',pickup_finish:'Pickup completion',pod_mail:'POD notice',broker_arrival:'Broker arrival update',
  lumper_request:'Revised RateCon request',driver_notice:'Driver requirements',
  ai_usage:'AI usage reconciliation',broker_watch:'Broker Watch'
});
const actions=Object.freeze({
  invoice_delivery:'Check the existing invoice and provider receipt. Reconcile the exact claim before retrying; never create a duplicate invoice.',
  invoice_bounce:'Review the existing bounce recovery and the linked resend. Confirm provider delivery before closing the incident; funding remains separate.',
  pickup_mail:'Check the saved documents and the existing pickup packet. If delivery is uncertain, reconcile that packet before a retry.',
  pickup_finish:'The reviewed pickup packet is already accepted. Verify the exact stop and its saved loading/clearance state; complete only through the existing authorized pickup workflow after confirmation. Do not resend the email.',
  pod_mail:'Check the original POD and existing notice. Preserve the document and reconcile the recorded send status before retrying.',
  broker_arrival:'Verify the actual check-in and assigned broker recipient. Review the existing arrival notice; do not invent a new arrival event.',
  lumper_request:'Check the verified payer, original RateCon and existing revised-rate request. Do not add an unapproved fee.',
  driver_notice:'Check the existing assigned-driver requirement and provider state. If the email result is unknown, review before another send.',
  ai_usage:'Keep the reserved cost until the original usage is reconciled. Do not repeat the paid inference to obtain a usage record.',
  broker_watch:'Check the mailbox authorization, last successful checkpoint and pending window; resume from the saved checkpoint.'
});
const reasons=Object.freeze({finish_pending_after_mail:'Email accepted · Finish still pending',review:'Needs review',retry:'Retry pending',missing:'Missing recipient',stale_submission:'Submission stalled',delayed:'Provider delay',bounced:'Provider bounce',complained:'Provider complaint',awaiting_provider:'Awaiting provider confirmation',bounce_recorded:'Bounce evidence recorded',failed:'Send failed',unknown:'Send outcome unknown',queued_notice:'Notice waiting',usage_unverified:'Usage not reconciled',mailbox_error:'Mailbox check failed',checkpoint_stale:'Mailbox checkpoint stale'});
const proofLabels=Object.freeze({provider_delivered:'Provider confirmed delivery',linked_resend_delivered:'Linked resend delivered',existing_packet_accepted:'Original packet accepted',existing_pickup_completion:'Exact pickup completion recorded',existing_notice_accepted:'Original notice accepted',existing_arrival_accepted:'Original arrival update accepted',existing_rate_request_accepted:'Existing rate request accepted',driver_notice_accepted:'Assigned-driver notice accepted',usage_reconciled:'Original usage reconciled',new_mailbox_checkpoint:'New successful mailbox checkpoint'});
export function healthGuidance(issue){
  const known=Object.hasOwn(actions,issue?.module);
  return {module:known?HEALTH_MODULES[issue.module]:'Other workflow',reason:Object.hasOwn(reasons,issue?.reason)?reasons[issue.reason]:'Review source record',action:known?(issue.module==='invoice_delivery'&&issue.reason==='bounce_recorded'?actions.invoice_bounce:actions[issue.module]):'Review the original source and verify its current state before taking action.',seenBefore:Number(issue?.previousRecoveries)>0,sourceNotRechecked:issue?.sourceNotRechecked===true};
}
export const recoveryLabel=proof=>Object.hasOwn(proofLabels,proof)?proofLabels[proof]:'Observed source recovery';
