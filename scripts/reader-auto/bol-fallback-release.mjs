import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.150',version:'110.4.151',buildPrefix:'v1104151-reader-bol-review',
  label:'Smart Reader · Check the BOL number',
  notes:['Keep readable shipping details visible when the AI check fails.',
    'Compare different readings of a BOL number on the original before choosing a load.'],
});
