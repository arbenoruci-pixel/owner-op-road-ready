import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.176',version:'110.4.177',buildPrefix:'v1104177-arrival-contacts',
  label:'MyLoad · Arrival emails',
  notes:['Report arrival once. Dispatch and the assigned broker receive their usual updates.',
    'Company Control can add a requested shipper or receiver email for an individual stop under the broker contact.'],
});
