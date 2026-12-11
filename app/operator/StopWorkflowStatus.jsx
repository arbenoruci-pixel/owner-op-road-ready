'use client';

import React from 'react';
import ui from './pickupWizard.module.css';

export default function StopWorkflowStatus({workflow}) {
  if(!workflow)return null;
  return <section className={ui.workflowStatus} data-tone={workflow.tone} aria-label="Stop progress">
    <strong>{workflow.title}</strong>
    <ul>{workflow.rows.map(row=><li key={row.key} data-state={row.state}>
      <span aria-hidden="true">{row.state==='done'?'✓':row.state==='attention'?'!':row.state==='working'?'…':'○'}</span>{row.label}
    </li>)}</ul>
    <div className={ui.workflowNext} role="status" aria-live="polite">
      <small>{workflow.owner} · Next action</small><b>{workflow.next}</b>
    </div>
    <small>{workflow.detail}</small>
  </section>;
}
