import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.183',version:'110.4.184',buildPrefix:'v1104184-shared-rate-checks',
  label:'MyLoad · Shared rate confirmation checks',
  notes:['Company Control reuses completed page checks across authorized office devices, even if you rename the original PDF.',
    'A revised PDF gets its own review. If the text differs between devices, compare it with the original.'],
});
