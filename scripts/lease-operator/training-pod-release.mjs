import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.168',version:'110.4.169',buildPrefix:'v1104169-training-pod',
  label:'MyLoad · Training Demo delivery',
  notes:['Delivery and pickup use the same Smart Scan, Take Photo and Import File buttons in Training Demo. Preview signed POD pages, remove a file or undo before review.'],
});
