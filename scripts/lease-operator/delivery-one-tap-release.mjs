import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.208',version:'110.4.209',buildPrefix:'v1104209-delivery-one-tap',
  label:'MyLoad · One-tap POD sending and delivery completion',
  notes:[
    'Use one primary Send POD & Finish Delivery action with the saved signed POD and assigned broker email.',
    'Reconcile the exact existing email attempt before sending, with duplicate protection and automatic retry of confirmed unsent files.',
    'Keep extra delivery review tools under Details and allow a permitted stop to finish with email follow-up clearly flagged.',
    'Preserve offline document recovery, account separation and the protected DOT/logbook code.',
  ],
});
