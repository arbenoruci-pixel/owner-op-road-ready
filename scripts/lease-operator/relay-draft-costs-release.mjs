import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.193',version:'110.4.194',buildPrefix:'v1104194-weekly-costs',
  label:'MyLoad · Weekly draft costs',
  notes:['Add one-time ELD, drug test and other items to an editable Amazon weekly draft.',
    'Review the revised net before saving an updated settlement PDF.'],
});
