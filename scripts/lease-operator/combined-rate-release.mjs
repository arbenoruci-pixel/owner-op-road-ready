import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.177',version:'110.4.178',buildPrefix:'v1104178-combined-rate',
  label:'MyLoad · Smart Reader',
  notes:['Import Carrier Rate and Load Confirmation PDFs with numbered stops and a separate carrier fee table.',
    'Review the broker contact, stop references, printed hours and broker requirements before assigning a driver.'],
});
