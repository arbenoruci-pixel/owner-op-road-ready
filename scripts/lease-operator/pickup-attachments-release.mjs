import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.161',version:'110.4.162',buildPrefix:'v1104162-pickup-attachments',
  label:'MyLoad · Pickup documents',
  notes:['Confirm loaded to open the scanner and add multiple BOL pages, seal or cargo photos.',
    'Drivers and owners can add more files to an active load after completing pickup.'],
});
