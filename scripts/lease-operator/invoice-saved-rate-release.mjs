import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.184',version:'110.4.185',buildPrefix:'v1104185-invoice-saved-rate',
  label:'MyLoad · Verify the saved rate on the invoice',
  notes:['Open Review signed PDF on the invoice. Close the original, then choose Verify rate to confirm the amount and delivery count.',
    'Eligible signed PDFs already on the load can be filed for billing without another upload.'],
});
