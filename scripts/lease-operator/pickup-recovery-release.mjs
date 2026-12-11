import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.201',version:'110.4.202',buildPrefix:'v1104202-pickup-recovery',
  label:'MyLoad · Finish pickup recovery',
  notes:['Refresh saved pickup files and email receipts when returning to the app or reconnecting.',
    'Show failed uploads clearly and let the driver explicitly continue with reviewed saved files.',
    'Reuse the accepted email receipt when the driver confirms Finish pickup.'],
});
