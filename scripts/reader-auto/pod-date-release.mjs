import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.151',version:'110.4.152',buildPrefix:'v1104152-confirm-pod-date',
  label:'Smart Reader · BOL number and load',
  notes:['Check the BOL number first. When the document type is unclear, review the suggested POD.',
    'Match the load by BOL number and see its existing trip logbooks in the load folder.'],
});
