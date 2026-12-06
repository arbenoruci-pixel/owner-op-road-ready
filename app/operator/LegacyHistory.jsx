'use client';

import { useEffect, useRef, useState } from 'react';
import { usePortalClient } from './PortalSession.jsx';
import { allFoldersHref, readLegacyPage } from './legacyFolderLink.js';
import styles from './operator.module.css';
import folders from './legacyHistory.module.css';

export default function LegacyHistory({ operatorId, accountId, refresh }) {
  const client = usePortalClient();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [records, setRecords] = useState(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const summary = useRef(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(false);
    setRecords(null);
    readLegacyPage(client, operatorId, accountId, page).then(
      result => { if (active) setRecords(result); },
      () => { if (active) setError(true); }
    );
    return () => { active = false; };
  }, [client, operatorId, accountId, page, refresh, open, retry]);
  function changePage(next) {
    setPage(next);
    summary.current?.focus();
  }
  return (
    <details className={styles.card + ' ' + folders.history} onToggle={event => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) setRecords(null);
    }}>
      <summary ref={summary}><strong>Earlier RoadReady load folders</strong></summary>
      {open && <div className={styles.detail}>
        {error ? <><p role="alert">Could not load earlier folders.</p>
            <button type="button" onClick={() => setRetry(n => n + 1)}>Try again</button></>
          : !records ? <p role="status">Loading folders…</p>
          : <>
            {records.rows.map(load => <div className={folders.row} key={load.legacy_key}>
              <div>
                <strong>{load.load_number ? 'Load ' + load.load_number : 'Load folder'}</strong>
                <span>{[load.broker_name, load.delivery_date || load.pickup_date].filter(Boolean).join(' · ')}</span>
                <small>{[load.origin, load.destination].filter(Boolean).join(' → ')}</small>
              </div>
              {load.href === allFoldersHref ? <a href={load.href}>Open all folders</a>
                : <a href={load.href} aria-label={'Open folder for load ' + load.load_number}>Open folder</a>}
            </div>)}
            {!records.rows.length && <p>No earlier folders on this page.</p>}
            {(page > 0 || records.more) && <div className={folders.pager}>
              <button type="button" disabled={!page} onClick={() => changePage(page - 1)}>Previous</button>
              <span role="status">Page {page + 1}</span>
              <button type="button" disabled={!records.more} onClick={() => changePage(page + 1)}>Next</button>
            </div>}
          </>}
        {!records?.rows.some(load => load.href === allFoldersHref) &&
          <a href={allFoldersHref}>Open all RoadReady folders</a>}
      </div>}
    </details>
  );
}
