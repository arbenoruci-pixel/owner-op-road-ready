import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.153',version:'110.4.154',buildPrefix:'v1104154-company-trip',
  label:'MyLoad · Trip progress and invoice requests',
  notes:['See which load is active, up next or completed in My Drivers. Open a load to check each stop and its paperwork.',
    'Request an invoice by email from the office after delivery. Submission to FirstLine stays separate.'],
});
