import React from 'react';

export default function ArrivalContactField({kind,name,value,onChange,label}) {
  return <label>{label||((kind==='pickup'?'Shipper':'Receiver')+' arrival email (only if requested)')}
    <input type="email" name={name} maxLength={254} autoComplete="off" autoCapitalize="none" spellCheck={false}
      value={value} onChange={e=>onChange(e.target.value)} placeholder="Leave blank to skip"/>
    {!label&&<small>Sent automatically when the driver reports arrival at this stop.</small>}
  </label>;
}

export function ArrivalContactGroup({stops,onChange}) {
  return <details>
    <summary>Shipper &amp; receiver arrival emails (optional)</summary>
    <small>Only add requested addresses. We’ll email each contact when the driver reports arrival at their stop.</small>
    {stops.map((stop,i)=>{
      const location=stop.place?.trim()||stop.address?.trim();
      const label=['Stop '+(i+1),stop.kind==='pickup'?'Shipper':stop.kind==='delivery'?'Receiver':'Contact',location].filter(Boolean).join(' · ');
      return <div key={stop.key}>
        {stop.arrivedAt||stop.doneAt?<small>{label} · {stop.arrivedAt?'Arrival already reported':'Stop complete'} · No resend</small>:
          <ArrivalContactField label={label} name={stop.key+'ArrivalNotifyEmail'} value={stop.arrivalNotifyEmail||''}
            onChange={value=>onChange(i,value)}/>}
      </div>;
    })}
  </details>;
}
