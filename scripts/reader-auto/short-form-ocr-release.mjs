import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.148',version:'110.4.149',buildPrefix:'v1104149-smart-reader-ocr',
  label:'Smart Reader · Photo recognition',
  notes:['Read short-form headings across OCR punctuation variations.',
    'Check matching rows from separate photo reads when freight table headings are faint.'],
});
