import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.186',version:'110.4.187',buildPrefix:'v1104187-firstline-receipt',
  label:'MyLoad · FirstLine delivery status',
  notes:['Check Hotmail for a FirstLine receipt or a delivery failure after sending. The owner can record the result on the invoice.',
    'You can also save the reviewed PDF for upload through FirstLine Mobile.'],
});
