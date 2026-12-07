import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.174',version:'110.4.175',buildPrefix:'v1104175-relay-import',
  label:'MyLoad · Import Amazon',
  notes:['Import a Relay workbook from the driver’s Settlements tab. Review completed loads, trip totals, singles and cancellations.',
    'Confirm the assignment and deductions to generate one weekly draft and save the original report.'],
});
