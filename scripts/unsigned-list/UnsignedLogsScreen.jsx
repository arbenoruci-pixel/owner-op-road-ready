import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Header } from '../../shared/ui/Chrome.jsx';
import { localDayKey } from '../../shared/utils/date.js';
import { signableLogDays } from './signing.js';
import { createUnsignedReviewClient, unsignedReviewEnvironment } from './unsignedReviewClient.js';
import { unsignedDayTitle } from './unsignedDayTitle.js';
import { visibleReviews } from './visibleReviews.js';

function durationLabel(mins) {
  const h = Math.floor(Math.max(0, mins) / 60);
  const m = Math.max(0, mins) % 60;
  return `${h} hr, ${m} min`;
}

function UnsignedRow({ day, state, revision, watch, client, hasSavedSignature, signingBusy, onOpenDay, onSignDay }) {
  const row = useRef(null);
  const [summary, setSummary] = useState(null);
  const title = useMemo(() => unsignedDayTitle(day), [day]);
  const complete = summary?.revision === revision;
  useEffect(() => {
    if (!watch || complete || signingBusy) return;
    return watch(row.current, async signal => {
      try {
        client.current ??= createUnsignedReviewClient();
        const result = await client.current.reviewDay(state, day, {signal});
        if (!signal.aborted) setSummary({revision, result});
      } catch {
        if (!signal.aborted) setSummary({revision, result:null});
      }
    });
  }, [watch, client, state, revision, day, signingBusy, complete]);
  const result = complete ? summary.result : null;
  const pending = watch && !complete;
  return (
    <div ref={row} className="unsigned-log-row">
      <button className="unsigned-log-main" onClick={() => onOpenDay(day)}>
        <b>{title}</b>
        <span>{result ? `${durationLabel(result.durationMinutes)} · ${result.label}` : pending ? 'Checking log details…' : 'Open day to review'}</span>
        {!!result?.count && <em>{result.count} review item{result.count === 1 ? '' : 's'}</em>}
      </button>
      <button className="unsigned-sign-btn" disabled={signingBusy} onClick={() => hasSavedSignature ? onSignDay(day) : onOpenDay(day)}>
        {hasSavedSignature ? 'Sign' : 'Add signature'}
      </button>
    </div>
  );
}

export default function UnsignedLogsScreen({ state, days:providedDays, onBack, onOpenDay, onSignDay, onSignAll, signingReview, signingBusy = false }) {
  const today = localDayKey();
  const days = useMemo(() => providedDays || signableLogDays(state), [providedDays, state, today]);
  const hasSavedSignature = !!state.driverSignature?.dataUrl;
  const environment = unsignedReviewEnvironment();
  const revision = useMemo(() => ({}), [state, today, environment]);
  const watch = useMemo(() => typeof window !== 'undefined' && window.Worker && window.IntersectionObserver ? visibleReviews(window) : null, []);
  const client = useRef(null);
  useEffect(() => () => { client.current?.dispose(); client.current = null; }, []);
  return (
    <section className="screen unsigned-screen active">
      <Header title="Unsigned Logs" onBack={onBack} right="Review" onRight={() => days[0] && onOpenDay(days[0])} />
      <div className="unsigned-intro">
        Please review and sign completed DOT log days before continuing. Today stays out of this list until the day is complete.
      </div>
      {!days.length && (
        <div className="unsigned-empty">
          <b>No unsigned completed logs</b>
          <span>Signed days are clear. Today will appear here after it becomes a completed log day.</span>
        </div>
      )}
      {signingReview}
      <div className="unsigned-list">
        {days.map(day => <UnsignedRow key={day} day={day} state={state} revision={revision} watch={watch}
          client={client} hasSavedSignature={hasSavedSignature} signingBusy={signingBusy} onOpenDay={onOpenDay} onSignDay={onSignDay} />)}
      </div>
      {hasSavedSignature && days.length > 1 && (
        <button className="unsigned-sign-all" disabled={signingBusy} onClick={() => onSignAll ? onSignAll(days) : days.forEach(day => onSignDay(day))}>
          Sign listed logs with saved signature
        </button>
      )}
    </section>
  );
}
