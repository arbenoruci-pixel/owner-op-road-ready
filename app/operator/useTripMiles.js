'use client';

import {useEffect,useState} from 'react';
import {loadMileageIndex,tripMileageDetails} from './tripMileage.js';

// Only load the public index for rendered trips. No driver, account or
// stop information is needed to fetch the common static mileage file.
export default function useTripMiles(load,stops,previous) {
  const enabled=Boolean(load && stops?.length);
  const [index,setIndex]=useState(undefined);
  useEffect(()=>{
    if (!enabled) return;
    let active=true;
    const refresh=()=>loadMileageIndex().then(data=>{
      if (active) setIndex(old=>data ?? old ?? null);
    });
    refresh();
    globalThis.addEventListener?.('online',refresh);
    return ()=>{active=false;globalThis.removeEventListener?.('online',refresh);};
  },[enabled]);
  return {...tripMileageDetails(load || {},stops || [],previous,index),loading:enabled && index===undefined,index};
}
