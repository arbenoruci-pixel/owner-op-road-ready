import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.197',version:'110.4.198',buildPrefix:'v1104198-invoice-email-recovery',
  label:'MyLoad · Reliable invoice email handoff',
  notes:['Prepare the invoice PDF and keep email actions ready while you review it.',
    'Recheck documents when returning from your mail app, with a clear retry if the check fails.',
    'Keep download and email options available until you confirm how the invoice was submitted.'],
});
