import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.200',version:'110.4.201',buildPrefix:'v1104201-invoice-resend',
  label:'MyLoad · Resend saved invoices',
  notes:['Keep Resend available for an issued invoice when delivery needs another attempt.',
    'Prepare a Hotmail draft with the exact original PDF and the same invoice number.',
    'Recover failed sends and matching bounce notices as unsent Hotmail drafts.',
    'Keep draft preparation, message submission and recipient confirmation separate.'],
});
