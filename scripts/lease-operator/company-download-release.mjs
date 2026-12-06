import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.154',version:'110.4.155',buildPrefix:'v1104155-pod-download',
  label:'MyLoad · Download documents and review POD pages',
  notes:['Download the original PDF or photo in Company Control. On supported phones, use Share to save a copy to Files.',
    'Review flagged POD pages before uploading. Live POD scans keep the full photo when a crop risks cutting off printed details.'],
});
