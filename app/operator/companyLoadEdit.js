import {arrivalContact} from './arrivalContact.js';
import {dispatchMileage} from './tripMileage.js';
import {sourceKind} from './stopPresentation.js';
import {checkStopOrder,validateEditedTime} from './appointmentWindow.js';
import {brokerEmail,brokerDialNumber} from './stopGuide.js';

export const stopFields={place:'Facility',address:'Street address',reference:'Reference number',schedule:'Appointment window',at:'Appointment time (ISO with offset)',zone:'Time zone',note:'Stop instructions'};
export const ruleFields={brokerEmail:'Broker email',brokerPhone:'Broker phone',tracking:'Tracking',detention:'Detention',layover:'Layover',lumper:'Lumper',podDeadline:'POD deadline'};
export const loadFieldsEdit={load_number:'Load number',broker_name:'Broker',reefer_instructions:'Temperature instructions'};
const clean=value=>String(value??'').trim();

export function companyLoadDraft(load,route) {
  const rules={...load.broker_rules};
  rules.brokerEmail=brokerEmail(load);
  if(!Object.hasOwn(rules,'brokerPhone')) rules.brokerPhone=rules.broker_phone ?? rules.brokerContact?.phone ?? load.steps?.find(s=>s?.brokerPhone)?.brokerPhone;
  const mileage=dispatchMileage(load,route);
  return {
    mileage:{loaded:clean(mileage.loaded),empty:clean(mileage.empty)},
    ...Object.fromEntries(Object.keys(loadFieldsEdit).map(k=>[k,clean(load[k])])),
    rules:Object.fromEntries(Object.keys(ruleFields).map(k=>[k,clean(rules[k])])),
    stops:route.map(s=>Object.fromEntries([...Object.keys(stopFields),'arrivalNotifyEmail'].map(k=>[k,clean(s[k])]))),
    notes:(load.steps||[]).map(s=>clean(s?.detail)),
    extra:'',
  };
}

export function dispatchChanges(load,route,draft) {
  const original=companyLoadDraft(load,route);
  const patch={};
  for(const key of Object.keys(loadFieldsEdit)) if(draft[key]!==original[key]) patch[key]=clean(draft[key])||null;
  const rules={};
  for(const key of Object.keys(ruleFields)) if(draft.rules[key]!==original.rules[key]) rules[key]=clean(draft.rules[key])||null;
  if(rules.brokerPhone&&!brokerDialNumber(rules.brokerPhone))throw Error('Enter one valid broker phone number with area code.');
  if (draft.mileage.loaded!==original.mileage.loaded || draft.mileage.empty!==original.mileage.empty) {
    const tripMileage={};
    const routeChanged=draft.stops.some((stop,i)=>stop.address!==original.stops[i].address);
    for (const key of ['loaded','empty']) {
      const value=clean(draft.mileage[key]);
      if (!value || (routeChanged && value===original.mileage[key])) continue;
      if (!/^\d{1,5}$/.test(value) || (key==='loaded' && Number(value)===0)) throw Error('Enter whole miles. Loaded miles must be greater than zero.');
      tripMileage[key]=Number(value);
    }
    rules.tripMileage=tripMileage;
  }
  if(Object.keys(rules).length) patch.broker_rules=rules;

  const steps=(load.steps||[]).map((s,i)=>draft.notes[i]===original.notes[i]?s:{...s,detail:clean(draft.notes[i])});
  if(Object.hasOwn(rules,'brokerPhone')){
    // Record the explicit office choice alongside the original PDF contact.
    // A pre-existing disagreement between imported contacts never counts as an edit.
    const idx=steps.findIndex(s=>/^broker contact$/i.test(clean(s?.title)));
    if(idx>=0)steps[idx]={...steps[idx],officePhone:rules.brokerPhone};
    else if(load.broker_rules?.broker_phone||load.broker_rules?.brokerContact?.phone)
      steps.push({title:'Broker contact',detail:rules.brokerPhone||'Phone cleared',officePhone:rules.brokerPhone});
  }
  if(draft.extra.trim())steps.push({title:'Dispatch instructions',detail:draft.extra.trim()});
  if(JSON.stringify(draft.stops)!==JSON.stringify(original.stops)){
    const sourceIndexes={pickup:[],delivery:[]};
    steps.forEach((s,i)=>{const kind=sourceKind(s);if(kind)sourceIndexes[kind].push(i);});
    const routeChanged=draft.stops.some((row,i)=>Object.keys(stopFields).some(k=>row[k]!==original.stops[i][k]));
    const appointmentChanged=(row,i)=>['schedule','at','zone'].some(k=>row[k]!==original.stops[i][k]);
    const rows=draft.stops.map((row,i)=>{
      const old=original.stops[i],label=(route[i].kind==='pickup'?'Pickup ':'Delivery ')+route[i].number;
      if(row.address!==old.address&&!clean(row.address))throw Error('Check the address for '+label+'.');
      if(!appointmentChanged(row,i))return row;
      return {...row,...validateEditedTime(row,old,label)};
    });
    if(draft.stops.some(appointmentChanged))checkStopOrder(rows);
    let prepend,append;
    const lastDrop=route.filter(s=>s.kind==='delivery').at(-1);
    route.forEach((stop,i)=>{
      const fields=rows[i], kind=stop.kind;
      const idx=sourceIndexes[kind][stop.number-1], source=steps[idx]||{};
      const label=(kind==='pickup'?'Pickup':'Delivery')+' '+stop.number;
      const emailChanged=fields.arrivalNotifyEmail!==original.stops[i].arrivalNotifyEmail;
      const email=emailChanged?arrivalContact(fields.arrivalNotifyEmail,label):source.arrivalNotifyEmail;
      // An email-only edit must leave all other stops and their original instructions intact.
      if(!routeChanged){
        if(!emailChanged)return;
        if(idx!==undefined){
          steps[idx]={...source};
          if(email)steps[idx].arrivalNotifyEmail=email;
          else delete steps[idx].arrivalNotifyEmail;
          return;
        }
        if(!fields.address)throw Error('Check the address for '+label+'.');
        const contact={kind,title:label,address:fields.address,detail:fields.address,arrivalNotifyEmail:email};
        if(kind==='pickup')prepend=contact;
        else append=contact;
        return;
      }
      const duplicate=stop.address!=null && route.some(other=>other!==stop && other.kind===kind && other.address?.toLowerCase()===stop.address.toLowerCase());
      const identity=source.id || ((stop.address?.trim()||stop.place||'pending')+(duplicate?':'+[stop.place,stop.reference,stop.schedule,stop.at].filter(x=>x!=null).join('|'):''));
      const record={...source,kind,id:identity,title:source.title || label,
        address:fields.address,place:fields.place,detail:fields.note===original.stops[i].address&&fields.address!==original.stops[i].address?fields.address:fields.note,reference:fields.reference,schedule:fields.schedule,
        at:fields.at||null,zone:fields.zone||null};
      if(email)record.arrivalNotifyEmail=email;
      else delete record.arrivalNotifyEmail;
      if(fields.address!==original.stops[i].address) for(const key of ['street','city','state','zip'])delete record[key];
      if(idx!==undefined)steps[idx]=record;
      else if(kind==='pickup')prepend=record;
      else append=record;
      if(kind==='pickup'&&stop.number===1 || stop===lastDrop){
        patch[kind+'_address']=fields.address||null;patch[kind+'_number']=fields.reference||null;
        patch[kind+'_at']=fields.at||null;patch[kind+'_timezone']=fields.zone||null;
      }
    });
    if(prepend)steps.unshift(prepend);
    if(append)steps.push(append);
  }
  if(JSON.stringify(steps)!==JSON.stringify(load.steps))patch.steps=steps;
  return patch;
}
