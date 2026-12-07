import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.178',version:'110.4.179',buildPrefix:'v1104179-scan-broker',
  label:'MyLoad · Scan and email paperwork',
  notes:['Loading done opens the BOL camera. Confirm unloaded opens the signed POD camera.',
    'Use Add more to collect pages, then Upload & email broker to send the reviewed document to the assigned address.',
    'If a delivery still has unsent paperwork, review it when you finish the stop.'],
});
