import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.156',version:'110.4.157',buildPrefix:'v1104157-company-settlements',
  label:'MyLoad · Driver settlements',
  notes:['Open a driver in Company Control to switch between Loads and Settlements.',
    'Drivers without loads open to their weekly statements and saved PDFs.'],
});
