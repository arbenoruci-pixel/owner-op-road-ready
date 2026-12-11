import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.204',version:'110.4.205',buildPrefix:'v1104205-scanner-paper-frame',
  label:'MyLoad · Scanner edges and colored backgrounds',
  notes:[
    'Keep the suggested page outline aligned with the full photo at every phone size.',
    'Recover paper detection on textured colored backgrounds using the existing validated color detector.',
    'Preserve saved scan drafts, deliberate automatic capture and manual photo controls.',
  ],
});
