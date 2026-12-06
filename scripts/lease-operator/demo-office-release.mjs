import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.165',version:'110.4.166',buildPrefix:'v1104166-office-demo',
  label:'MyLoad · Five-stop test',
  notes:['Practice one pickup and five deliveries in the private Narta demo. Test messages go only to the office inbox.'],
});
