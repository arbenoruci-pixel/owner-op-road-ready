import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.181',version:'110.4.182',buildPrefix:'v1104182-rate-layouts',
  label:'MyLoad · Shared rate confirmation layouts',
  notes:['Company Control remembers verified field locations after assignment and reads fresh values from matching PDFs across your company’s devices.',
    'Check each suggestion before assigning. Gemini stays optional.'],
});
