import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.171',version:'110.4.172',buildPrefix:'v1104172-invoice-button',
  label:'MyLoad · Invoice button in Trip progress',
  notes:['Generate invoice stays in Trip progress and opens the saved PDF when an invoice is already on file.'],
});
