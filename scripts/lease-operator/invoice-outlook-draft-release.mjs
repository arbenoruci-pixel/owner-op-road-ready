import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.198',version:'110.4.199',buildPrefix:'v1104199-invoice-outlook-draft',
  label:'MyLoad · Invoice attachments in Outlook',
  notes:['Choose the invoice, rate confirmation, PODs and receipts as separate attachments.',
    'Open a saved Outlook draft after its attached files are verified.',
    'Keep the same draft when checking again after an interrupted connection.'],
});
