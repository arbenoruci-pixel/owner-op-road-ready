import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.164',version:'110.4.165',buildPrefix:'v1104165-demo-driver',
  label:'MyLoad · Demo driver',
  notes:['Open Demo driver in Profile to practice a full pickup and delivery or start at the receiver.',
    'Use sample paperwork, your camera or local files. Messages are simulated and leaving clears the demo.'],
});
