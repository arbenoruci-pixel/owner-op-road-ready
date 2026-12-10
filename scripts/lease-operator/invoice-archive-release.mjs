import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.199',version:'110.4.200',buildPrefix:'v1104200-invoice-archive',
  label:'MyLoad · Open saved invoices',
  notes:['Keep Open invoice available after a FirstLine submission.',
    'Save the exact submitted PDF so it can be viewed and downloaded from the load.',
    'Show confirmed FirstLine receipts without preparing a duplicate submission.'],
});
