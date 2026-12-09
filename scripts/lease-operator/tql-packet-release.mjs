import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.188',version:'110.4.189',buildPrefix:'v1104189-tql-packet',
  label:'MyLoad · TQL rate and driver instructions',
  notes:['Import a matching TQL rate confirmation and driver information sheet together. Read the carrier rate, full stop addresses and references; keep appointments marked NEED TO SET pending. Preserve both original PDFs inside the combined packet.'],
});
