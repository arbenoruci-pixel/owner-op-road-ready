import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.185',version:'110.4.186',buildPrefix:'v1104186-approve-invoice',
  label:'MyLoad · Approve the rate and generate the invoice',
  notes:['Check the delivery date and tap Approve rate con. Once all signed PODs are approved, the invoice PDF opens for review.',
    'Review any lumper charges and use Send to FirstLine to submit the packet.'],
});
