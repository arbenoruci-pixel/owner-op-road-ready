import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.139',
  version:'110.4.140',
  buildPrefix:'v1104140-recovery',
  label:'Open logbook corrections on the active phone',
  notes:['Check the active logbook when opening corrections and show what needs attention.'],
});
