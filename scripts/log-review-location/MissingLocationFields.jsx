import React, {useEffect, useLayoutEffect, useRef} from 'react';
import {DutySection,DutyFieldGrid} from './DutyForm.jsx';

const useFocusEffect=typeof window==='undefined' ? useEffect : useLayoutEffect;

export default function MissingLocationFields({fields, city, state, onCity, onState}) {
  const first=useRef(null);
  useFocusEffect(()=>{
    const input=first.current;
    if (input) { input.focus(); input.select(); input.scrollIntoView?.({block:'center'}); }
  },[]);
  return <DutySection title="Recorded location">
    <DutyFieldGrid>
      {['city','state'].map(part=>{
        const isCity=part==='city', label=isCity?'City':'State';
        if (!fields.includes(part)) return <label key={part}><span>{label}</span><input aria-label={label} value={isCity?city:state} readOnly /></label>;
        return <label key={part}><span>{label}</span>
          <input aria-label={label} ref={part===fields[0]?first:undefined}
            value={isCity?city:state} onChange={event=>isCity?onCity(event.target.value):onState(event.target.value.toUpperCase())}
            maxLength={isCity?undefined:2} placeholder={isCity?'City':'ST'} autoComplete="off"
            autoCapitalize={isCity?'words':'characters'} />
        </label>;
      })}
    </DutyFieldGrid>
  </DutySection>;
}
