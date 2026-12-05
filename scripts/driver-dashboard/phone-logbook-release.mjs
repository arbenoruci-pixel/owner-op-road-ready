import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.141',
  version:'110.4.142',
  buildPrefix:'v1104142-phone-home',
  label:'Open Logbook at the top on a phone',
  notes:['Keep the phone dashboard on one scrolling surface and show Open today when entering Logbook from Home.'],
});
