import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.187',version:'110.4.188',buildPrefix:'v1104188-best-bay',
  label:'MyLoad · Best Bay rate confirmations',
  notes:['Read Best Bay single-pickup and single-delivery appointments, references, freight, broker contact and terms from supported PDFs. Review uncertain time zones.'],
});
