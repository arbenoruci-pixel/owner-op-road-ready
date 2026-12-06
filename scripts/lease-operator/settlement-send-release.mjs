import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.160',version:'110.4.161',buildPrefix:'v1104161-send-settlement',
  label:'MyLoad · Share weekly settlements',
  notes:['Review the driver and email before sharing a saved weekly draft.',
    'Drivers can open their PDF in Pay. Company Control shows app and email status separately.'],
});
