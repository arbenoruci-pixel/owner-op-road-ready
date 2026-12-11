import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.206',version:'110.4.207',buildPrefix:'v1104207-operator-tap-recovery',
  label:'MyLoad · Touch recovery and the correct saved workspace',
  notes:[
    'Keep unfinished scans available to resume without opening a hidden modal when the app starts.',
    'Remember the verified workspace and restore its saved information on a cold offline launch.',
    'Wait for account verification to persist before saving the first offline data, and retain essential tab summaries within existing storage limits.',
  ],
});
