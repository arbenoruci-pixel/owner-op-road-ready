import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.202',version:'110.4.203',buildPrefix:'v1104203-office-pickup',
  label:'MyLoad · Office pickup confirmation',
  notes:['Let the assigned carrier explicitly confirm a completed pickup from the driver preview.',
    'Require a saved BOL, accepted email receipt and any required broker clearance before confirmation.',
    'Keep email submission separate from pickup completion and record the confirming account.'],
});
