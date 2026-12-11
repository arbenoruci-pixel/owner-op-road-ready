import {publishAppVersion} from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion:'110.4.207',version:'110.4.208',buildPrefix:'v1104208-operator-local-first',
  label:'MyLoad · The same driver workflow with or without signal',
  notes:[
    'Open the normal LOAD, PAY, DOCS and TRUCK workspace from verified information saved on this phone.',
    'Save arrival, check-in, loading, unloading, original photos and reviewed pickup/delivery steps durably before advancing.',
    'Replay original tap times and immutable document/email requests automatically when the app can connect, with duplicate protection and server acknowledgement.',
    'Prepare the driver interface and scanner assets for a cold offline launch while preserving account boundaries and the protected logbook.',
  ],
});
