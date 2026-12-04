import {settlementInbox} from './payInbox.js';
import {payWeek} from './payPresentation.js';

export function ownPayWeeks(activityWeeks, relayPeriods) {
  const rows = new Map(settlementInbox(relayPeriods, []).map(row => [row.key, row]));
  for (const activity of activityWeeks) {
    const key = activity.week_start;
    const prior = rows.get(key);
    const hasAmounts = activity.has_recorded_amounts;
    rows.set(key, {
      key, date:payWeek(key), periods:prior?.periods || [], activity,
      source:prior ? 'Amazon Relay · Own truck' : 'Own truck',
      status:!prior && hasAmounts ? 'Recorded margin' : '',
      // A Relay payout and an own-truck margin can overlap. Open the week to see each.
      amount:!prior && hasAmounts ? activity.margin_cents : null,
      version:JSON.stringify([prior?.version, hasAmounts, activity.gross_cents, activity.expense_cents]),
    });
  }
  return [...rows.values()].sort((a,b) => Number(a.key.startsWith('report-')) - Number(b.key.startsWith('report-')) || b.key.localeCompare(a.key));
}
