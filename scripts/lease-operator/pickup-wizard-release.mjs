import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.162',version:'110.4.163',buildPrefix:'v1104163-pickup-wizard',
  label:'MyLoad · Guided pickup',
  notes:['Follow four steps from loading through BOL, cargo and seal photos to a final review.',
    'Send the selected files from Narta with a driver CC and office copy. Saved receipts prevent duplicate sends.'],
});
