import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.138',
  version:'110.4.139',
  buildPrefix:'v1104139-log-review',
  label:'Open the exact logbook entry',
  notes:[
    'Open confirmed corrections from Log Check on the logbook phone.',
    'Tap a duty transition to edit its time directly.',
    'A missing location opens the recorded date and field that needs attention.',
  ],
});
