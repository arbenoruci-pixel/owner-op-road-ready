import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.145',
  version:'110.4.146',
  buildPrefix:'v1104146-driver-clock',
  label:'Driver log time zone',
  notes:['Change the log time zone from Logbook or any day. Each driver keeps their own selection.',
    'Signed days identify their original clock. The live clock shows the selected home-terminal time.'],
});
