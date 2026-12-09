import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.192',version:'110.4.193',buildPrefix:'v1104193-android-scroll',
  label:'MyLoad · Android scrolling',
  notes:['Restore touch scrolling in the installed Android MyLoad app.',
    'Reach every driver and the office tools below the inbox.'],
});
