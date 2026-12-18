'use client';

import React, {useState} from 'react';
import {brokerCallOptions, brokerDialNumber} from './stopGuide.js';
import css from './step3.module.css';

function PhoneIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7.1 3.4 9.5 8l-2 2.1a15 15 0 0 0 6.4 6.4l2.1-2 4.6 2.4c.7.4 1 1.1.8 1.9-.4 1.8-1.8 2.8-3.6 2.6C10 20.5 3.5 14 2.6 6.2c-.2-1.8.8-3.2 2.6-3.6.8-.2 1.5.1 1.9.8Z"/>
  </svg>;
}

function BrokerNumber({load,stop}) {
  const [number,setNumber] = useState('');
  const {assigned,directions} = brokerCallOptions(load,stop);
  if (assigned) return <a className={css.callBroker} href={assigned.href} title={assigned.label} aria-label="Call broker">
    <PhoneIcon/><span>Call broker<small>{assigned.label}</small></span>
  </a>;
  const entered = brokerDialNumber(number);
  return <details className={css.callOptions}>
    <summary className={css.callBroker}><PhoneIcon/> Call broker</summary>
    <div className={css.callFields}>
      {directions?.length ? directions.map(({phone,detail},index) => <div key={index}>
        <small>{detail}</small><a className={css.callBroker} href={phone.href}>Call {phone.label}</a>
      </div>) : <small>No assigned broker phone on this load.</small>}
      <label>Broker phone<input type="tel" autoComplete="off" value={number} placeholder="Enter broker number" onChange={e=>setNumber(e.target.value)}/></label>
      {entered && <a className={css.callBroker} href={entered.href}>Call {entered.label}</a>}
    </div>
  </details>;
}

export default function BrokerCall({load,stop,facilityCalls=[]}) {
  const label = stop.kind === 'pickup' ? 'Call shipper' : 'Call receiver';
  return <>
    <BrokerNumber load={load} stop={stop}/>
    {facilityCalls.length === 1 && <a className={css.callBroker} href={facilityCalls[0].href} title={facilityCalls[0].detail}>
      <PhoneIcon/> {label}
    </a>}
    {facilityCalls.length > 1 && <details className={css.callOptions}>
      <summary className={css.callBroker}><PhoneIcon/> {label}</summary>
      <div className={css.callFields}>
        {facilityCalls.map(phone => <div key={phone.href}><small>{phone.detail}</small>
          <a className={css.callBroker} href={phone.href}>Call {phone.label}</a></div>)}
      </div>
    </details>}
  </>;
}
