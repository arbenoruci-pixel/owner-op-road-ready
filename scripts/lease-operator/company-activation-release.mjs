import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.190',version:'110.4.191',buildPrefix:'v1104191-company-activation',
  label:'MyLoad · Share a company activation code',
  notes:['Company owners can create a one-use activation code and share it directly with a new team member.',
    'The invited member activates company access and chooses a password without waiting for an invitation email.'],
});
