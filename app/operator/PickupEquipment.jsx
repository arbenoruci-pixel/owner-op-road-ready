'use client';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {pickupEquipmentInput,pickupEquipmentResponse,pickupEquipmentLabel} from './pickupEquipment.js';
import css from './pickupEquipment.module.css';

// An independent, load/stop-specific record. A slow or unavailable metadata
// request must not prevent the existing check-in, scanner or finish workflow.
export default function PickupEquipment({client,load,stop,readOnly=false,hidden=false,disabled=false,demo=false}){
  const [scope,setScope]=useState(null),[equipment,setEquipment]=useState(''),[temperature,setTemperature]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const version=useRef(0),lock=useRef(false);
  const reload=useCallback(async()=>{
    if(lock.current)return;
    const ticket=++version.current;lock.current=true;setBusy(true);setError('');
    try{
      const result=demo?{editable:true,routeVersion:'demo',driverVersion:'demo',record:null}:
        await client.rpc('rr_pickup_equipment_get',{p_load_id:load.id,p_stop_key:stop.key});
      if(!demo&&result.error)throw Error('Could not check saved trailer details.');
      const next=pickupEquipmentResponse(demo?result:result.data);
      if(ticket!==version.current)return;
      setScope(next);
      setEquipment(next.record?.equipment||'');
      setTemperature(next.record?.temperatureF==null?'':String(next.record.temperatureF));
    }catch{if(ticket===version.current)setError('Trailer details unavailable. Reconnect and tap Retry. Pickup paperwork remains available.');}
    finally{if(ticket===version.current){lock.current=false;setBusy(false);}}
  },[client,load.id,stop.key,demo]);
  useEffect(()=>{
    setScope(null);setEquipment('');setTemperature('');setError('');
    void reload();
    return()=>{++version.current;lock.current=false;};
  },[reload,stop.workflowRouteVersion,stop.workflowDriverVersion]);
  async function save(nextType=equipment,nextTemp=temperature){
    if(lock.current||disabled||readOnly||!scope?.editable)return;
    let value;
    try{value=pickupEquipmentInput(nextType,nextTemp);}
    catch(e){setError(e.message);return;}
    const ticket=++version.current;lock.current=true;setBusy(true);setError('');
    try{
      const data=demo?{...scope,record:{...value,id:'demo-reading',recordedAt:new Date().toISOString()}}:
        await client.rpc('rr_pickup_equipment_save',{p_load_id:load.id,p_stop_key:stop.key,
          p_equipment:value.equipment,p_temperature_f:value.temperatureF,
          p_route_version:scope.routeVersion,p_driver_version:scope.driverVersion,p_previous_id:scope.record?.id||null});
      if(!demo&&data.error)throw Error('Could not confirm the trailer details.');
      const next=pickupEquipmentResponse(demo?data:data.data);
      if(next.record?.equipment!==value.equipment||next.record.temperatureF!==value.temperatureF)throw Error('Saved reading did not match.');
      if(ticket!==version.current)return;
      setScope(next);setEquipment(value.equipment);
      setTemperature(value.temperatureF==null?'':String(value.temperatureF));
    }catch{
      if(ticket===version.current)setError('Not confirmed. Keep the reading and retry when connected. If dispatch changed the stop, reload the saved details first.');
    }finally{if(ticket===version.current){lock.current=false;setBusy(false);}}
  }
  function choose(value){
    if(busy||disabled||readOnly||!scope?.editable)return;
    setError('');setEquipment(value);
    if(value==='dry_van'){setTemperature('');void save(value,'');}
  }
  let matching=false,valid=false;
  try{
    const value=pickupEquipmentInput(equipment,temperature);valid=true;
    matching=scope?.record?.equipment===value.equipment&&scope.record.temperatureF===value.temperatureF;
  }catch{}
  if(hidden)return null;
  const canEdit=!readOnly&&scope?.editable;
  const unavailable=disabled||busy;
  const saved=scope?.record;
  return <section className={css.panel} aria-label="Pickup trailer and temperature">
    <div className={css.head}><strong>Trailer type</strong>{saved&&<small className={css.saved}>Saved</small>}</div>
    {busy&&!scope&&<small role="status">Checking trailer details…</small>}
    {error&&<p className={css.warning} role="alert">{error}</p>}
    {saved&&(!canEdit||!matching)&&<small className={css.saved}>Saved: {pickupEquipmentLabel(saved)}</small>}
    {canEdit?<><div className={css.choices} role="group" aria-label="Trailer type">
      <button type="button" disabled={unavailable} aria-pressed={equipment==='reefer'} onClick={()=>choose('reefer')}>Reefer</button>
      <button type="button" disabled={unavailable} aria-pressed={equipment==='dry_van'} onClick={()=>choose('dry_van')}>Dry Van</button>
    </div>
    {equipment==='reefer'&&<div className={css.reading}>
      <label htmlFor={'reefer-temp-'+load.id+'-'+stop.key}>Reefer temperature at pickup (°F)</label>
      <div className={css.inputRow}>
        <button type="button" className={css.sign} aria-label="Toggle negative temperature" disabled={unavailable}
          onClick={()=>setTemperature(t=>t.startsWith('-')?t.slice(1):'-'+t)}>±</button>
        <input id={'reefer-temp-'+load.id+'-'+stop.key} type="text" inputMode="decimal" autoComplete="off"
          value={temperature} disabled={unavailable} placeholder="e.g. 34" maxLength={6}
          onChange={e=>{setTemperature(e.target.value);setError('');}}/>
        <span>°F</span>
      </div>
      <small>Enter the reading shown on the reefer. Confirm the required setpoint separately with dispatch if instructions conflict.</small>
      {load.reefer_instructions&&<details><summary>Load temperature instructions</summary><p>{load.reefer_instructions}</p></details>}
      {!matching&&<button type="button" className={css.save} disabled={unavailable||!valid} onClick={()=>void save()}>Save temperature</button>}
    </div>}
    {equipment==='dry_van'&&!matching&&<button type="button" className={css.save} disabled={unavailable} onClick={()=>void save()}>Save Dry Van</button>}
    {matching&&<small className={css.saved} role="status">✓ {pickupEquipmentLabel(saved)} recorded for this pickup.</small>}
    {!equipment&&<small>Choose the trailer used for this pickup.</small>}
    </>:scope&&!saved?<small>{readOnly?'Trailer details not recorded.':'Trailer details can be recorded after the pickup arrival is confirmed.'}</small>:null}
    {demo&&<small>Practice only.</small>}
    {error&&<button type="button" className={css.retry} disabled={unavailable} onClick={()=>void reload()}>Reload saved details</button>}
    {!scope&&!busy&&!error&&<button type="button" className={css.retry} disabled={unavailable} onClick={()=>void reload()}>Retry</button>}
  </section>;
}
