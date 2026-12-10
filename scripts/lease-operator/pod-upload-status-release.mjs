import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.194', version:'110.4.195', buildPrefix:'v1104195-pod-upload',
  label:'MyLoad · POD upload and broker email status',
  notes:['Prepare the scanned POD during review so it is ready when you tap Upload.',
    'Check broker email status and use the saved original if the email comes back.'],
});
