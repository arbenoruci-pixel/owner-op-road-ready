import { publishAppVersion } from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion: '110.4.136',
  version: '110.4.137',
  buildPrefix: 'v1104137-owner-folders',
  label: 'Completed load folders and Smart Scan',
  notes: [
    'See completed and active loads together and scan a POD from its folder.',
    'Check the load and document type when scanning into a folder.',
    'Prepare an invoice once every delivery is complete and the required originals have been accepted.',
  ],
});
