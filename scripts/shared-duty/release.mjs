import { publishAppVersion } from '../publish-app-version.mjs';

await publishAppVersion({
  previousVersion: '110.4.137',
  version: '110.4.138',
  buildPrefix: 'v1104138-shared-duty',
  label: 'Move a duty status boundary',
  notes: [
    'Move the end of one status and the start of the next together.',
    'Review the affected times before saving. Ordinary edits and group moves preserve recorded coverage.',
  ],
});
