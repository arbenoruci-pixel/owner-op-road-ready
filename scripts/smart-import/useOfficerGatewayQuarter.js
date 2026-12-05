'use client';
import {useEffect, useMemo, useState} from 'react';
import {auditAccountId} from './truckAuditData.js';
import {readOfficerGatewayQuarter, withOfficerGatewayRows} from './officerGatewayQuarter.js';

const empty = {rows:[], sources:[], warnings:[], status:'loading'};

export function useOfficerGatewayQuarter({accountId, truck, quarter, owner, revision}) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify([accountId, truck, quarter, revision]);
  useEffect(() => {
    if (!accountId || !truck) return;
    const controller = new AbortController();
    const update = value => {
      if (!controller.signal.aborted && accountId === auditAccountId()) setResult({key, value});
    };
    readOfficerGatewayQuarter({accountId, truck, quarter, signal:controller.signal}).then(update).catch(error => {
      update({...empty, status:'unavailable', warnings:[error.message || 'Could not check the private gateway originals.']});
    });
    return () => controller.abort();
  },[key,accountId,truck,quarter]);
  // A new truck, quarter or login must never see the prior selection's data,
  // even for the single render before its fetch effect starts.
  const archive = result?.key === key && accountId && truck ? result.value : empty;
  const combinedOwner = useMemo(() => withOfficerGatewayRows(owner, archive.rows), [owner,archive.rows]);
  return {owner:combinedOwner, sources:archive.sources, verifiedRows:archive.rows, status:archive.status, warnings:archive.warnings};
}
