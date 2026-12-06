import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.158',version:'110.4.159',buildPrefix:'v1104159-smart-invoice',
  label:'MyLoad · Invoice & AI Scan',
  notes:['My Drivers shows the current trip. Open a driver to see each invoice.',
    'Review the rate and signed proofs by delivery, then preview the complete invoice packet.',
    'Use AI Scan to fix selected pages and keep the original.'],
});
