import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.191',version:'110.4.192',buildPrefix:'v1104192-stop-wizard',
  label:'MyLoad · Clear pickup and delivery steps',
  notes:['Pickup and delivery use the same Stop, Files, Review and Finish steps.',
    'Correct a saved pickup file type before sending, with the original photo preserved.',
    'Review all saved documents together and see the email status before finishing.'],
});
