import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.172',version:'110.4.173',buildPrefix:'v1104173-generate-settlement',
  label:'MyLoad · Generate settlement',
  notes:['Generate a weekly draft from completed deliveries, fuel and adjustments at the Monday midnight Chicago cutoff.',
    'Fuel carried forward shows the original purchase date. Open weeks are previews.'],
});
