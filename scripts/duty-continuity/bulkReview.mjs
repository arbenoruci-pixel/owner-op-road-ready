import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

function install(file,marker,edits) {
  let source=readFileSync(file,'utf8');
  if (source.includes(marker)) return;
  for (const [from,to] of edits) {
    assert.equal(source.split(from).length,2,'Expected one history review anchor: '+from.slice(0,70));
    source=source.replace(from,()=>to);
  }
  writeFileSync(file,source);
}

for (const [name,target] of [
  ['BulkDutyReview.jsx','source/src/modules/logbook/BulkDutyReview.jsx'],
  ['bulkReview.css','source/src/modules/logbook/bulkReview.css'],
  ['repairHistory.js','source/src/core/compliance/repairHistory.js'],
]) copyFileSync(new URL('./'+name,import.meta.url),target);

const app='source/src/app/App.jsx';
const marker="import BulkDutyReview from '../modules/logbook/BulkDutyReview.jsx';";
install(app,marker,[
  ["import DayLogScreen from '../modules/logbook/DayLogScreen.jsx';",
   marker+`
import {applyHistoryRepair} from '../core/compliance/repairHistory.js';
import {canReviewDuty} from './reviewLink.js';
import {assertActiveDevice} from '../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {getConfirmedDeliveryReceipt} from '../../../lib/owner-op-cloud/confirmedDutyDelivery.js';
import '../modules/logbook/bulkReview.css';
import DayLogScreen from '../modules/logbook/DayLogScreen.jsx';`],
  ["  if (state.view === 'logbook') return (", `  const historyLease = offlineHydrated ? deviceSessionStatus() : null;
  const historyReviewAllowed = canReviewDuty(state) && historyLease?.active === true
    && Boolean(historyLease.uid) && historyLease.receive !== true;
  if (state.view === 'dutyGapReview' && historyReviewAllowed) {
    const sameDevice = lease => lease?.active === true && lease.receive !== true &&
      lease.uid === historyLease.uid && lease.sid === historyLease.sid && lease.generation === historyLease.generation;
    async function confirmHistoryReview(plan,ids) {
      if (!navigator.onLine || !sameDevice(deviceSessionStatus()) || !sameDevice(await assertActiveDevice())) {
        return {ok:false,reason:'Reconnect on the active logbook device and reopen this review.'};
      }
      let result={ok:false,reason:'The active logbook changed. Reopen this review.'};
      const now=new Date();
      flushSync(()=>setState(current=>{
        if (current.view !== 'dutyGapReview' || !canReviewDuty(current) || !sameDevice(deviceSessionStatus())) return current;
        result=applyHistoryRepair(current,plan,now,ids);
        return result.state || current;
      }));
      return result;
    }
    function openReviewDay(day,afterRepair) {
      if (!sameDevice(deviceSessionStatus())) return;
      const now=new Date();
      setState(current=>{
        if (current.view !== 'dutyGapReview' || !canReviewDuty(current)) return current;
        const next=openDutyReview(current,day,now);
        if(next===current) return current;
        // Return to the normal date editor and certification workflow.
        const tab=afterRepair && next.certifyStatus?.[day]==='Needs Recertification' ? 'sign' : 'log';
        return {...next,roadGuardTabRequest:{...next.roadGuardTabRequest,tab}};
      });
    }
    return <BulkDutyReview key={[historyLease.uid,historyLease.generation,state.activeDriverId].join('_')} state={state}
      onBack={()=>setState(current=>({...current,view:'logbook',sheet:null}))}
      onApply={confirmHistoryReview} onOpenDay={openReviewDay} loadReceipt={getConfirmedDeliveryReceipt}/>;
  }

  if (state.view === 'logbook') return (`],
  ['<ToolsSheet state={state} onClose=',`<ToolsSheet state={state}
        onReviewGaps={historyReviewAllowed ? ()=>setState(current=>canReviewDuty(current)
          ? openDutyReview({...current,sheet:null},'gaps') : current) : undefined} onClose=`],
]);

install('source/src/shared/ui/ToolsSheet.jsx','onReviewGaps &&',[
  ['{ state, onClose, onDot, onWallet,','{ state, onClose, onReviewGaps, onDot, onWallet,'],
  ['        <button className="choice-card" onClick={onDayTransfer}>',`        {onReviewGaps && <button className="choice-card" onClick={onReviewGaps}><b>Review log gaps</b><span>Review missing time across your recorded days.</span></button>}
        <button className="choice-card" onClick={onDayTransfer}>`],
]);
