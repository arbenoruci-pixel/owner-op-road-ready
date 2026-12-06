import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.159',version:'110.4.160',buildPrefix:'v1104160-weekly-settlement',
  label:'MyLoad · Weekly settlement',
  notes:['Open a freight driver’s Settlements to check the weekly amount, completed loads and fuel.',
    'Review recurring costs and add one-time deductions or credits.',
    'Preview the check amount and download the itemized draft.'],
});
