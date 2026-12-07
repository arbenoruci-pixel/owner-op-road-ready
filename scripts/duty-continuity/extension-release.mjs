import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.175',version:'110.4.176',buildPrefix:'v1104176-duty-continuity',
  label:'RoadReady · Duty continuity and MyLoad dispatch',
  notes:['Correct Start, End or status in Edit and save directly without Insert.',
    'Show adjacent entries of the same status together and keep each original available under Edit entries.',
    'Keep active manual duty statuses running through midnight and restarts.',
    'Import a rate confirmation in Company Control, review the stops and original PDF, then choose a driver.',
    'Use Check with AI on selected pages to compare quoted suggestions before dispatch.'],
});
