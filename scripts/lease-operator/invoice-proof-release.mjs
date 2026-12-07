import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.179',version:'110.4.180',buildPrefix:'v1104180-invoice-proof',
  label:'MyLoad · Review and send invoices',
  notes:['Review delivery opens the next pending proof. Close the preview to approve or reject it.',
    'Send invoice prepares a smaller email copy when needed. Review the pages and choose Confirm send to submit to FirstLine.'],
});
