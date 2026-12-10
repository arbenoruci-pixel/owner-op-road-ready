import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.196',version:'110.4.197',buildPrefix:'v1104197-invoice-email',
  label:'MyLoad · Invoice email options',
  notes:['Open the complete invoice PDF in your email app and send it yourself, with direct sending still available.',
    'Show the next pending POD review even when delivery coverage is already verified.'],
});
