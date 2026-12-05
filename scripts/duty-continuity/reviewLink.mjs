import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

const app='source/src/app/App.jsx';
const target='source/src/app/reviewLink.js';
let source=readFileSync(app,'utf8');
function replace(before,after) {
  assert.equal(source.split(before).length,2,'Duty review link anchor changed: '+before.slice(0,72));
  source=source.replace(before,()=>after);
}
const imports="import {openDutyReview,parseDutyReviewFragment} from './reviewLink.js';";
if (!source.includes(imports)) {
  replace("import {freightReferenceCatalog}",imports+`
import {DEVICE_EVENT,deviceSessionStatus} from '../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {freightReferenceCatalog}`);
  replace("  const [offlineHydrated, setOfflineHydrated] = useState(false);",`  const [offlineHydrated, setOfflineHydrated] = useState(false);
  const [linkedGapReview,setLinkedGapReview] = useState(null);`);
  replace('  React.useEffect(()=>{\n    window.__rrAccountState=',`  React.useEffect(()=>{
    if (!offlineHydrated) return;
    function openReview() {
      const destination=parseDutyReviewFragment(window.location.hash);
      const device=deviceSessionStatus();
      if (!destination || device?.active!==true || device.receive===true ||
          !navigator.onLine || document.visibilityState==='hidden') return;
      const book=accountLiveRef.current;
      if (!book || document.activeElement?.matches('input,textarea,select,[contenteditable=true]')) return;
      const now=new Date();
      if (openDutyReview(book,destination,now)===book) return;
      // Leave a pending link in place while another driver or editor is open.
      // Unknown fragments, including auth callbacks, belong to other routes.
      window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
      const driver=book.activeDriverId;
      setState(current=>{
        const live=deviceSessionStatus();
        return current.activeDriverId===driver && live?.active===true && !live.receive &&
          live.uid===device.uid && live.generation===device.generation
          ? openDutyReview(current,destination,now) : current;
      });
      if (destination!=='gaps') setLinkedGapReview({day:destination,driver,at:now.getTime()});
    }
    openReview();
    const windowEvents=['hashchange','pageshow','online','focus',DEVICE_EVENT];
    windowEvents.forEach(name=>window.addEventListener(name,openReview));
    document.addEventListener('visibilitychange',openReview);
    return ()=>{
      windowEvents.forEach(name=>window.removeEventListener(name,openReview));
      document.removeEventListener('visibilitychange',openReview);
    };
  },[offlineHydrated,state.activeDriverId,state.sheet,state.selectMode]);
  // The existing wizard consumes the request on its first render. Keep it out
  // of the saved navigation so closing or reloading never replays a link.
  React.useEffect(()=>{ if (linkedGapReview) setLinkedGapReview(null); },[linkedGapReview]);
  const linkedGapOpen=linkedGapReview && state.view==='day' && state.activeDay===linkedGapReview.day &&
    state.activeDriverId===linkedGapReview.driver && linkedGapReview.at===state.roadGuardTabRequest?.at;
  React.useEffect(()=>{
    window.__rrAccountState=`);
  replace('      <DayLogScreen\n        state={readLogbookDayState(state, state.activeDay)}',
    `      <DayLogScreen
        state={readLogbookDayState(linkedGapOpen ? {...state,roadGuardTabRequest:{...state.roadGuardTabRequest,source:'open-coverage-wizard'}} : state, state.activeDay)}`);
}
writeFileSync(app,source);
copyFileSync(new URL('./reviewLink.js',import.meta.url),target);
