import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.163',version:'110.4.164',buildPrefix:'v1104164-pickup-parts',
  label:'MyLoad · Large pickups',
  notes:['Send all selected BOL pages, cargo and seal photos with one tap. Large pickups go out in numbered emails.',
    'Resume an interrupted pickup without repeating confirmed emails.'],
});
