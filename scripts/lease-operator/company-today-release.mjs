import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.152',version:'110.4.153',buildPrefix:'v1104153-company-inbox',
  label:'Company Control · MyLoad Inbox',
  notes:['Open Needs Attention to review stop documents, appointments, invoice drafts and prior weekly settlements.',
    'Search My Drivers by name, load number, broker or city. Open a driver to see their loads, stops and documents.'],
});
