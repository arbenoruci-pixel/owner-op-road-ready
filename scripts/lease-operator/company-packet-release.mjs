import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.169',version:'110.4.170',buildPrefix:'v1104170-company-invoice',
  label:'MyLoad · Invoice wizard and POD page repair',
  notes:['Generate an invoice from the rate confirmation, review who paid each lumper and preview the FirstLine packet. Fix a single POD page with AI edges and keep the original.'],
});
