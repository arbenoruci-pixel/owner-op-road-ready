import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.157',version:'110.4.158',buildPrefix:'v1104158-office-tools',
  label:'MyLoad · Office tools',
  notes:['Completed trips clear pickup BOL alerts. Delivery paperwork stays visible for review.',
    'Office tools groups related tasks and matches documents to the selected driver.',
    'Open a verified load to preview its invoice draft. Recorded invoices stay out of draft preparation.'],
});
