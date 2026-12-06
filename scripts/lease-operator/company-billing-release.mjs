import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.155',version:'110.4.156',buildPrefix:'v1104156-company-billing',
  label:'MyLoad · Invoice and payment status',
  notes:['Company Control shows Invoiced and Paid alongside trip completion in My Drivers.',
    'Open a completed load to record an invoice or payment. Verified FirstLine payments update the badge automatically.'],
});
