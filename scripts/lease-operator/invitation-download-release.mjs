import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.189',version:'110.4.190',buildPrefix:'v1104190-invite-download',
  label:'MyLoad · Invitation links and completed load downloads',
  notes:['Copy a company invitation link for the invited email. Email submission remains separate from delivery confirmation.',
    'Download complete original POD and BOL files from Completed Load, or combine all PODs in delivery order.'],
});
