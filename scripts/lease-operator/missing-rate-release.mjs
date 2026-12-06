import {publishAppVersion} from '../publish-app-version.mjs';
await publishAppVersion({
  previousVersion:'110.4.170',version:'110.4.171',buildPrefix:'v1104171-invoice-originals',
  label:'MyLoad · Invoice originals and missing rate confirmations',
  notes:['Open an existing invoice from the load, attach a missing signed rate PDF for review and see which PODs still need a decision.'],
});
