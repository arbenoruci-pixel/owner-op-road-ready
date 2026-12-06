import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.146',version:'110.4.147',buildPrefix:'v1104147-owner-folders',
  label:'Owner load folders',
  notes:['View your MyLoad originals in Loads, Files and My month.', 'Open earlier RoadReady folders from MyLoad without adding dispatch or pay records.'],
});
