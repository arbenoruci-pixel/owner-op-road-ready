// Read-only office hints based on the existing owner snapshot. No new polling,
// messages, financial actions, rule promotions or driver-side state changes.
import {usableCents,validOperationsStatus} from './operations-playbooks.js';

const MINUTE=60000, DAY=86400000;
const officeCalendar=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'});
const text=x=>typeof x==='string'&&x.trim()!=='';
function dayIndex(iso){
  if(typeof iso!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(iso))return NaN;
  const ms=Date.parse(iso+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===iso?ms/DAY:NaN;
}
function instant(iso){
  if(typeof iso!=='string'||!/^\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/i.test(iso)||
    !Number.isFinite(dayIndex(iso.slice(0,10))))return NaN;
  return Date.parse(iso.replace(' ','T'));
}
function officeDay(ms){
  const parts=Object.fromEntries(officeCalendar.formatToParts(ms).map(p=>[p.type,p.value]));
  return dayIndex([parts.year,parts.month,parts.day].join('-'));
}
// Wait for two complete intervening weekdays. This is a review cadence,
// never an assumed funding deadline or a bank holiday calendar.
function fundingReviewDue(ack,today){
  let count=0;
  for(let day=officeDay(ack)+1;day<today;day++){
    const dow=new Date(day*DAY).getUTCDay();
    if(dow>0&&dow<6&&++count===2)return true;
  }
  return false;
}

function reviewRoute(load,now,add,already){
  if(!Array.isArray(load.stops)||load.routeTruncated!==false)return;
  const stops=load.stops;
  if(stops.some(s=>!text(s?.key)||!['pickup','delivery'].includes(s.kind))||
     new Set(stops.map(s=>s.key)).size!==stops.length)return;
  const singlePickup=load.status==='picked_up'&&stops.filter(s=>s.kind==='pickup').length===1;
  // An actual check-in can precede sync of the previous stop's completion.
  // Only a unique server timer can override route order for a detention notice.
  if(!Array.isArray(load.detention)||load.detention.length>1)return;
  const [timer]=load.detention;
  const next=stops.find(s=>!(singlePickup&&s.kind==='pickup')&&
    (load.detention.length?s.key===timer?.stopKey:!(instant(s.doneAt)<=now)));
  if(!next||next.doneAt!=null||next.handledAt!=null||next.podLinked===true)return;
  const phase=next.kind==='pickup'?'Pickup':'Delivery';
  const place=text(next.site)?' at '+next.site:'';
  // Existing server rules take over inside 45 minutes / 15 minutes.
  if(!timer&&next.checkedInAt==null&&!already('appointment_review',next.key)){
    const lead=(instant(next.appointment)-now)/MINUTE;
    if(lead>45&&lead<=120){
      add('appointment_soon',phase+' in the next two hours',
        'Check the appointment'+place+' and confirm a safe ETA with dispatch.',next.key,next.appointment);
    }
  }
  if(!timer||already('detention_contact',next.key))return;
  const lead=(instant(timer.notifyAt)-now)/MINUTE;
  if(timer.contactedAt!=null||!(instant(timer.checkInAt)<=now)||!(lead>15&&lead<=30))return;
  const broker=timer.brokerRule===true;
  add('detention_soon',broker?'Detention notice approaching':'Backup detention reminder approaching',
    'Verify the check-in'+place+' and any broker contact. '+(broker?
      'Prepare the required notice if the driver is still waiting.':
      'Check the RateCon for the actual notice terms before contacting the broker.'),next.key,timer.notifyAt);
}

// Finished stops disappear from the active detention timers. Screen recent
// unbilled waits separately. Two hours is a review threshold only, and time
// before the scheduled appointment cannot inflate it.
function reviewWaits(load,now,add,already){
  if(load.billing?.state!=='not_submitted'||load.routeTruncated!==false||!Array.isArray(load.stops))return;
  const stops=load.stops;
  if(stops.some(s=>!text(s?.key))||new Set(stops.map(s=>s.key)).size!==stops.length)return;
  for(const s of stops){
    if(!['pickup','delivery'].includes(s.kind)||already('detention_contact',s.key))continue;
    const start=Math.max(instant(s.checkedInAt),instant(s.appointment));
    const end=instant(s.handledAt),done=instant(s.doneAt);
    if(!(end-start>=120*MINUTE&&end>=now-7*DAY&&end<=done&&done<=now))continue;
    const minutes=Math.floor((end-start)/MINUTE);
    add('detention_review','Review possible detention'+(s.site?' at '+s.site:''),
      minutes+' minutes from the later of appointment or check-in to handling. Verify free time, notice and signed in/out times against the RateCon before invoicing.',s.key);
  }
}

function reviewMoney(load,now,today,add,already){
  const payout=load.payout;
  if(payout?.applicable===true&&payout.paidAt===null&&!already('payment_deadline')){
    const days=dayIndex(payout.deadline)-today;
    if(days===0||days===1){
      add('settlement_soon','Driver payout deadline '+(days===0?'today':'tomorrow')+' (CT)',
        'Verify the weekly settlement and any office payment already recorded before paying. Check driver-paid fuel for duplicate deductions.');
    }
  }
  const bill=load.billing;
  if(bill?.channel!=='FIRSTLINE_FACTORED'||!['submitted','funded_verified','paid_recorded'].includes(bill.state)||
     !text(bill.invoiceNumber)||!(instant(bill.submittedAt)<=now))return;
  const ack=instant(bill.acknowledgedAt);
  if(bill.state==='submitted'&&bill.paidAt===null&&bill.fundingVerified===false&&bill.manualPaid!==true&&
    bill.deliveryDisputed===false&&ack>=instant(bill.submittedAt)&&ack<=now&&fundingReviewDue(ack,today)&&
    !already('factor_receipt_pending')){
    add('funding_review','Reconcile FirstLine funding',
      'At least two full weekdays since acknowledgment. Match '+bill.invoiceNumber+' to the remittance and bank entry. Avoid resending the invoice.');
  }
  // A revised rate may include the lumper in the base or add it separately.
  // Only flag a total below both or between the two permitted amounts.
  const fee=usableCents(load.lumperCents),base=usableCents(load.grossCents),billed=usableCents(bill.amountCents);
  if(load.lumperApproved===true&&fee>0&&base>0&&billed>0&&Number.isSafeInteger(base+fee)&&
     billed!==base&&billed<base+fee&&!already('lumper_unapproved')){
    add('lumper_reconcile','Check billed lumper amount',
      'Compare the invoice with the approved revised rate and carrier receipt. Verify any adjustments before changing the amount.');
  }
}

export function preventiveReview(data){
  if(!validOperationsStatus(data))return [];
  const now=instant(data.observedAt);
  if(!Number.isFinite(now))return [];
  const today=officeDay(now),rows=new Map();
  for(const load of data.loads){
    if(!text(load?.id)||!text(load.operatorId)||!['assigned','picked_up','delivered','closed'].includes(load.status))continue;
    const already=(code,stopKey)=>data.issues.some(x=>x?.load_id===load.id&&x.rule_code===code&&
      (!stopKey||!x.stop_key||x.stop_key===stopKey));
    function add(code,label,action,stopKey=null,deadline=null){
      const key=JSON.stringify([load.operatorId,load.id,stopKey,code]);
      rows.set(key,{key,code,label,action,loadId:load.id,operatorId:load.operatorId,stopKey,
        loadNumber:load.number,driverName:load.driver,deadline});
    }
    // The owner snapshot only supplies a prior proven delivery after it
    // verifies every drop's current POD and subsequent billing. Money
    // reviews remain independent of the stale route status.
    if((load.status==='assigned'||load.status==='picked_up')&&!(dayIndex(load.provenDeliveryDate)<today)){
      const billed=['submitted','paid_recorded','funded_verified'].includes(load.billing?.state)&&
        instant(load.billing?.submittedAt)<=now;
      if(billed&&usableCents(load.docs?.pod)>0){
        add('active_billed','Active load with POD and invoice',
          'Check for remaining stops and reconcile the delivery date and status before contacting the driver or billing again.');
      }
      // A partial POD or early billing must never hide a later stop's timer.
      reviewRoute(load,now,add,already);
    }
    reviewWaits(load,now,add,already);
    reviewMoney(load,now,today,add,already);
  }
  const order={detention_soon:0,appointment_soon:1,settlement_soon:2,detention_review:3,lumper_reconcile:4,active_billed:5,funding_review:6};
  return [...rows.values()].sort((a,b)=>order[a.code]-order[b.code]||
    (a.deadline&&b.deadline?instant(a.deadline)-instant(b.deadline):0)||a.key.localeCompare(b.key));
}
