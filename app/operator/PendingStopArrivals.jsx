'use client';
import React, {createContext, useContext, useEffect, useMemo, useSyncExternalStore} from 'react';
import {arrivalQueue} from './pendingStopArrivals.js';
import {getOperatorWorkflowQueue} from './operatorWorkflowQueue.js';
import {workflowArrivalQueue} from './operatorWorkflowArrivals.js';
import {stopArrivalTime} from './stopGuide.js';

const ArrivalContext = createContext(null);
const empty = {};
const snapshot = () => empty;
const subscribe = () => () => {};

export function useArrivalSnapshot() {
  const queue = useContext(ArrivalContext);
  const entries = useSyncExternalStore(queue?.subscribe || subscribe, queue?.snapshot || snapshot, snapshot);
  return {queue, entries};
}

export function usePendingStop(loadId, stopKey) {
  const {queue, entries} = useArrivalSnapshot();
  return {queue, pending:queue && entries[queue.lookup(loadId, stopKey)]};
}

export function PendingArrivalProvider({userId, operatorId, enabled, client, children}) {
  const queue = useMemo(() => enabled && userId && operatorId ? (getOperatorWorkflowQueue(client)?workflowArrivalQueue(getOperatorWorkflowQueue(client)):arrivalQueue({
    userId, operatorId, client, storage:() => window.localStorage, online:() => window.navigator.onLine !== false,
  })) : null, [userId, operatorId, enabled, client]);
  useEffect(() => {
    if (!queue) return;
    queue.start();
    const retry = () => { if (!document.hidden) void queue.retry(); };
    window.addEventListener('online', queue.retry);
    window.addEventListener('pageshow', retry);
    window.addEventListener('storage', retry);
    document.addEventListener('visibilitychange', retry);
    const timer = window.setInterval(retry, 60000);
    return () => {
      queue.stop();
      window.clearInterval(timer);
      window.removeEventListener('online', queue.retry);
      window.removeEventListener('pageshow', retry);
      window.removeEventListener('storage', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [queue]);
  return <ArrivalContext.Provider value={queue}>{children}</ArrivalContext.Provider>;
}

export function PendingArrivalStatus() {
  const queue = useContext(ArrivalContext);
  const entries = useSyncExternalStore(queue?.subscribe || subscribe, queue?.snapshot || snapshot, snapshot);
  const waiting = Object.values(entries).filter(e => e.state === 'local' || e.state === 'checking');
  const reviews = Object.entries(entries).filter(([,e]) => e.state === 'review');
  if (queue?.localFirst || !waiting.length && !reviews.length) return null;
  return <aside aria-label="Arrival updates" data-operator-update-pending={Object.values(entries).some(e => e.durable === false) ? 'true' : undefined}>
    {waiting.length > 0 && <p role="status">{waiting.length} {waiting.length === 1 ? 'arrival awaits' : 'arrivals await'} dispatch confirmation. <button type="button" onClick={() => queue.retry()}>Retry sync</button></p>}
    {reviews.map(([key,entry]) => <div key={key}><p role="status">Arrival reported {stopArrivalTime(entry.reportedAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}. {entry.reason}</p>
      <button type="button" onClick={() => queue.dismiss(key)}>I confirmed with dispatch · clear reminder</button></div>)}
  </aside>;
}
