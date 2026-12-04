import {settlementInbox} from './payInbox.js';
import {payWeek} from './payPresentation.js';

export function ownPayWeeks(activityWeeks, relayPeriods, originals = []) {
  const rows = new Map(settlementInbox(relayPeriods, [], [], [], originals).map(row => [row.key, row]));
  for (const activity of activityWeeks) {
    const key = activity.week_start;
    const prior = rows.get(key);
    const hasAmounts = activity.has_recorded_amounts;
    rows.set(key, {
      ...prior, key, date:prior?.openDocument ? prior.date : payWeek(key), periods:prior?.periods || [], activity,
      source:prior ? prior.source + ' · Own truck' : 'Own truck',
      status:prior?.openDocument ? prior.status : !prior && hasAmounts ? 'Recorded margin' : '',
      // A Relay payout and an own-truck margin can overlap. Open the week to see each.
      amount:prior?.openDocument ? prior.amount : !prior && hasAmounts ? activity.margin_cents : null,
      version:JSON.stringify([prior?.version, hasAmounts, activity.gross_cents, activity.expense_cents]),
    });
  }
  return [...rows.values()].sort((a,b) => Number(a.key.startsWith('report-')) - Number(b.key.startsWith('report-')) || b.key.localeCompare(a.key));
}
