import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.166',version:'110.4.167',buildPrefix:'v1104167-pickup-gallery',
  label:'MyLoad · Pickup gallery',
  notes:['Use Smart Scan, Take Photo or Import File to add a BOL. Preview pickup files, remove them from the email or undo a removal.'],
});
