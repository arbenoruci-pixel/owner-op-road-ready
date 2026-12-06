import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.143',
  version:'110.4.144',
  buildPrefix:'v1104144-officer-review',
  label:'Signed HOS and route review',
  notes:['Quarterly and daily reviews use completed split-sleeper evidence and identify any remaining driving interval.',
    'DOT Check uses the recorded route status for the selected day.'],
});
