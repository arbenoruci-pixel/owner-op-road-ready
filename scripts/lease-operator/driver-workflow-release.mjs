import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.203',version:'110.4.204',buildPrefix:'v1104204-driver-workflow',
  label:'MyLoad · Clear steps and saved-page recovery',
  notes:['Keep pending pickup and delivery documents on the signed-in phone and recover unfinished pages after reopening.',
    'Show verified progress, the next required action and precise office attention cards.',
    'Use consistent delivery recovery and reviewed multipart paperwork submission.',
    'Add scanner page review, deliberate capture controls and recoverable scan drafts.',
    'Offer an optional saved-page document check with human review of the original.'],
});
