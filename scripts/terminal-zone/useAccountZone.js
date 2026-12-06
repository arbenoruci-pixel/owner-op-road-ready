import {useEffect, useLayoutEffect} from 'react';
import {cloudApi} from '../../../../lib/owner-op-cloud/client.js';
import {DEVICE_EVENT, deviceSessionStatus} from '../../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {DEFAULT_HOME_TERMINAL_TIMEZONE, getHomeTerminalTimeZone, persistHomeTerminalTimeZone} from './homeTerminalTime.js';
import {activeDutyDriver} from '../timeline/liveDutyOwnership.js';
import {applyAccountZone} from './driverZone.js';

// Older screens still use the stored terminal clock for localDayKey().
// Keep that clock synchronized on account receive, team switches and rollover.
export function useAccountZone(state, setState, hydrated) {
  const driver = activeDutyDriver(state);
  const zone = getHomeTerminalTimeZone(state);
  const hasChoice = Boolean(state.driverTerminalZones?.[driver]);
  useLayoutEffect(() => {
    if (hydrated) persistHomeTerminalTimeZone(zone);
  }, [hydrated, zone, driver]);

  useEffect(() => {
    if (!hydrated || hasChoice || zone === DEFAULT_HOME_TERMINAL_TIMEZONE || driver !== 'driver_primary') return;
    let cancelled = false, loading = false, checkedOwner = null;
    const owner = () => {
      const lease = deviceSessionStatus();
      if (!lease?.active || lease.receive || !navigator.onLine ||
          localStorage.getItem('owner-op-account-data-owner-v1') !== lease.uid) return null;
      return lease;
    };
    async function check() {
      const lease = owner();
      if (!lease || loading || checkedOwner === lease.uid) return;
      loading = true;
      try {
        const {account} = await cloudApi({action:'catalog'});
        const current = owner();
        if (cancelled || current?.uid !== lease.uid || current.generation !== lease.generation) return;
        checkedOwner = lease.uid;
        if (account?.profile?.terminalZoneRequest) {
          setState(book => applyAccountZone(book, account, lease.uid));
        }
      } catch {
        // Offline books remain usable. Retry at the next verified connection.
      } finally {
        loading = false;
      }
    }
    check();
    window.addEventListener(DEVICE_EVENT, check);
    window.addEventListener('road-ready-account-sync', check);
    window.addEventListener('online', check);
    return () => {
      cancelled = true;
      window.removeEventListener(DEVICE_EVENT, check);
      window.removeEventListener('road-ready-account-sync', check);
      window.removeEventListener('online', check);
    };
  }, [hydrated, driver, zone, hasChoice, setState]);
}
