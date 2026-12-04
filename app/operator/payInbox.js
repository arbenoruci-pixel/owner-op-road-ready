import {moveDay, weekStart} from './financials.js';
import {settlementDisplay} from '../../lib/rr-lease/intake-contract.js';

export function settlementInbox(periods, statements, activity = []) {
  const groups = new Map();
  function group(key) {
    if (!groups.has(key)) groups.set(key, {key, periods:[], statements:[]});
    return groups.get(key);
  }
  for (const period of periods) {
    const week = period.periodEnd && weekStart(period.periodEnd);
    group(week || 'report-' + period.invoiceId).periods.push(period);
  }
  for (const statement of statements) group(statement.week_start).statements.push(statement);
  for (const {date,id} of activity) {
    if (!date) continue;
    const row = group(weekStart(date));
    if (!row.activity) row.activity = [];
    row.activity.push(id);
  }
  const rows = [...groups.values()];
  for (const row of rows) {
    const {periods, statements} = row;
    const single = periods.length + statements.length === 1;
    const relay = periods[0];
    const statement = statements[0];
    const dated = !row.key.startsWith('report-');
    const commonPeriod = !statement && relay && periods.every(p => p.periodStart === relay.periodStart && p.periodEnd === relay.periodEnd);
    row.start = commonPeriod ? relay.periodStart : row.key;
    row.end = commonPeriod ? relay.periodEnd : moveDay(row.key,6);
    row.date = dated ? new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
      .formatRange(new Date(row.start+'T12:00:00Z'),new Date(row.end+'T12:00:00Z')) : relay.report.title;
    row.source = statements.length && periods.length ? 'Amazon Relay · RoadReady' : relay ? 'Amazon Relay' : 'RoadReady';
    row.status = single && relay?.draft ? 'Draft' : single && statement ? ({draft:'Draft',issued:'Issued',paid:'Statement'})[statement.status] : '';
    if (single && relay) row.amount = relay.netCents;
    if (single && statement) {
      try {
        const totals = settlementDisplay(statement);
        row.amount = statement.status === 'draft' && !totals.isConfirmed ? totals.estimatedNetCents : totals.netCents;
      } catch { /* The original statement shows its reconciliation error. */ }
    }
    const activityOnly = !relay && !statement;
    if (activityOnly) {
      row.source = 'Work & fuel';
      row.status = 'Awaiting settlement';
    }
    row.version = JSON.stringify([
      ...(activityOnly ? row.activity.sort() : []),
      ...periods.map(p => [p.report.id,p.draft?.id]).sort(),
      ...statements.map(s => [s.settlement_id,s.status,s.estimated_net_cents,s.net_cents,s.verified_net_cents]).sort(),
    ]);
  }
  return rows.sort((a,b) => Number(a.key.startsWith('report-')) - Number(b.key.startsWith('report-')) || b.key.localeCompare(a.key));
}
