import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const output='source/src/modules/cloud/AuthorizedLogbookRecoveryPage.jsx';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const original=read('../logbook-restore/RecoveryPage.jsx');
const legacyExport='export default function AuthorizedLogbookRecoveryPage(){return <AuthGate><Recovery/></AuthGate>;}';
assert.equal(original.split(legacyExport).length,2,'Check original restore page before installing');
const page=original.replace(legacyExport,'')
  .replace("import AuthGate from", "import RecoveryDeviceGate,{RecoveryReturnLink} from './RecoveryDeviceGate.jsx';\nimport {checkConfirmedDutyDelivery} from '../../../../lib/owner-op-cloud/confirmedDutyDelivery.js';\nimport AuthGate from")
  +read('confirmedPage.js').replace('export function confirmedRecoveryFlow','function confirmedRecoveryFlow')
  +'\n'+read('confirmedPage.jsx');
const before=readFileSync(output,'utf8');
if(before!==page) {
  assert.equal(createHash('sha256').update(before).digest('hex'),
    '98493ff29ac58efb390c2d920cb8318909fb7274604a8073986a001d3088be5b','Expected the exact corrections page from 110.4.139');
  writeFileSync(output,page);
}
