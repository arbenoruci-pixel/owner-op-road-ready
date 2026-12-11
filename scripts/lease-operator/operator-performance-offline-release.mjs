import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.205',version:'110.4.206',buildPrefix:'v1104206-operator-performance-offline',
  label:'MyLoad · Faster screens and saved information offline',
  notes:[
    'Keep camera detection off the main interface and release PDF pages outside the viewing window.',
    'Open previously saved load, pay, document and truck information without a network connection.',
    'Prepare the operator app shell separately from private information, with verified account access and clear saved timestamps.',
    'Load secondary tools and completed-load documents when opened; keep existing information visible during failed refreshes.',
  ],
});
