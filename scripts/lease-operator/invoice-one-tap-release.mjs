import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
 previousVersion:'110.4.209',version:'110.4.210',buildPrefix:'v1104210-invoice-pod-approval',
 label:'MyLoad · Review signed POD and approve invoice from one screen',
 notes:[
  'Open the exact signed POD and approve it directly inside the original preview.',
  'Use the confirmed final stop date and one carrier-owner action to approve POD coverage and prepare billing.',
  'Maintain original checksum, current rate amount, stop completion, prior invoices and FirstLine safeguards.',
  'No automatic invoice email; keep the protected DOT and logbook modules unchanged.',
 ],
});
