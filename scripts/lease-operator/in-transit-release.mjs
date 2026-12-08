import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.180',version:'110.4.181',buildPrefix:'v1104181-in-transit',
  label:'MyLoad · In Transit and rate confirmation import',
  notes:['After the last pickup is complete, the active load shows In Transit in MyLoad and Company Control until arrival at delivery.',
    'Import recognizes more broker labels and scanned Scotlynn forms. Check with AI starts on the page with the most load details.'],
});
