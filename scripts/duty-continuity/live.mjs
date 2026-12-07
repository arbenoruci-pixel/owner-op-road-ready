import {readFileSync, writeFileSync, copyFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Install after the locked runtime has been restored and its published feature
// installers applied. Match unique reviewed anchors; fail on upstream drift.
export function installLiveContinuity(root=process.cwd()) {
  const path = resolve(root,'source/src/app/App.jsx');
  const dest = resolve(root,'source/src/core/timeline/openDutyContinuity.js');
  let app=readFileSync(path,'utf8');
  const newImport="import {advanceOpenDuty, retainOpenDrivingAtMidnight, preserveLiveTail} from '../core/timeline/openDutyContinuity.js';";
  const copyModule=()=>copyFileSync(new URL('./openDutyContinuity.js',import.meta.url),dest);
  if(app.includes(newImport)) {copyModule();return;}
  function replace(before,after) {
    if(!app.includes(before) || app.indexOf(before)!==app.lastIndexOf(before)) throw Error('Unexpected duty writer source: '+before.slice(0,100));
    app=app.replace(before,()=>after);
  }
  function section(from,to,body) {
    const first=app.indexOf(from);
    const last=app.indexOf(to,first+from.length);
    if(first<0 || last<first || app.lastIndexOf(from)!==first) throw Error('Missing duty writer section '+from);
    replace(app.slice(first,last),body+'\n\n');
  }
  replace("import { applyManualDrivingMidnightContinuity } from '../core/timeline/manualDrivingContinuity.js';",newImport);
  section('function continueLiveNonDrivingDuty(saved, today, minute) {','function mergeDurableInspectionSnapshots(', `function dutyClockForState(saved, now) {
  const zone = getHomeTerminalTimeZone(saved);
  return {today:localDayKey(now, zone),minute:homeTerminalMinute(now, zone)};
}

function reconcileCurrentManualDrivingContinuity(saved = {}, now = new Date()) {
  return advanceOpenDuty(saved, dutyClockForState(saved, now));
}`);
  replace(`      const recovered = await recoverSuspiciousTodayState(savedWithDurableInspections);
      const continuous = reconcileCurrentManualDrivingContinuity(recovered, new Date(), {
        allowClosedGapRepair:false,
        forceActiveDriving:recovered.currentStatus === 'D',
        reason:'startup_manual_driving_continuity',
      });
      const corrected = applyUserConfirmedHubbardSleeperStopRepair(continuous);
      return normalizeState(preserveRecordedDays(saved, corrected, localDayKey(new Date(), getHomeTerminalTimeZone(saved))));`,
  `      const corrected = await recoverSuspiciousTodayState(savedWithDurableInspections);
      const now = new Date();
      const clock = dutyClockForState(saved, now);
      const guarded = preserveRecordedDays(saved, corrected, clock.today);
      const continuous = advanceOpenDuty(guarded, clock);
      const repaired = applyUserConfirmedHubbardSleeperStopRepair(continuous);
      return normalizeState(preserveRecordedDays(continuous, repaired, clock.today), now);`);
  replace('function normalizeState(s) {','function normalizeState(s, now = new Date()) {');
  replace(`  const proposed = normalizeStateLegacyV110(structuredClone(before));
  return reconcileCertificationStatusesV1032(applyRouteRemovals(preserveRecordedDays(before, proposed, localDayKey(new Date(), getHomeTerminalTimeZone(before)))));`,`  const clock = dutyClockForState(before, now);
  const proposed = normalizeStateLegacyV110(structuredClone(before), clock.today);
  const normalized = reconcileCertificationStatusesV1032(applyRouteRemovals(preserveRecordedDays(before, proposed, clock.today)));
  const preserved = preserveLiveTail(before, normalized, clock.today);
  return retainOpenDrivingAtMidnight(before, preserved, clock);`);
  replace('function normalizeStateLegacyV110(s) {\n  const today = localDayKey();','function normalizeStateLegacyV110(s, today) {');
  replace(`    const base = reconcileCurrentManualDrivingContinuity(s, now, {
      allowClosedGapRepair:false,
      forceActiveDriving:s.currentStatus === 'D',
      reason:'live_manual_driving_midnight_rollover',
    });`,`    const base = reconcileCurrentManualDrivingContinuity(s, now);`);
  // A live manual cursor and a GPS event are different sources. Retain the
  // legacy GPS source checks while protecting certified days in that path.
  replace('    const previousBase = continuousBaseForDay(base, sourceDay);',`    if ([sourceDay,today].some(day => base.signatureByDay?.[day]?.signed || base.signatureByDay?.[day]?.certifiedContent ||
        ['Certified','Needs Recertification'].includes(base.certifyStatus?.[day]))) return base;
    const previousBase = continuousBaseForDay(base, sourceDay);`);
  replace('      const manualDrivingSession = status === \'D\'\n        ? {',`      const liveTail = continuous.at(-1);
      const cursorDriver = base.activeDriverId || base.teamDrivers?.[0]?.id || 'driver_primary';
      const canOpenTail = liveTail?.status === status && !liveTail.paperLogEndV110315 && liveTail.startMin <= changeAt && changeAt < liveTail.endMin;
      const manualDrivingSession = status === 'D' && canOpenTail
        ? {`);
  replace(`          status:'D',
          eventId,
          startDay:day,`,`          status:'D',
          eventId:liveTail.id,
          driverId:cursorDriver,
          startDay:day,`);
  replace("liveNonDrivingDuty:['SB', 'OFF', 'ON'].includes(status) && continuous.at(-1)?.status === status ? { day, eventId:continuous.at(-1).id, status } : null,",
    "liveNonDrivingDuty:canOpenTail && ['SB', 'OFF', 'ON'].includes(status) ? {day,eventId:liveTail.id,status,driverId:cursorDriver} : null,");
  section("  // Keep today's log available, but never force", '  const rawEvents = useMemo(',`  // Resume elapsed duty immediately after a suspended tab or device wakes.
  React.useEffect(() => {
    if (!offlineHydrated) return;
    const reconcile = () => {
      const now = new Date();
      setState(s => {
        const today = localDayKey(now, getHomeTerminalTimeZone(s));
        const rolled = rolloverActiveDrivingIfNeeded(s, now);
        if (rolled.signatureByDay?.[today]?.signed || ['Certified','Needs Recertification'].includes(rolled.certifyStatus?.[today])) return rolled;
        const eventsByDay = { ...rolled.eventsByDay };
        const certifyStatus = { ...rolled.certifyStatus };
        const before = JSON.stringify(eventsByDay[today] || []);
        ensureTodayCarryover(eventsByDay, certifyStatus, today);
        refreshCarryoverIfOnlyPlaceholder(eventsByDay, today);
        const after = JSON.stringify(eventsByDay[today] || []);
        if (rolled !== s || before !== after || !s.eventsByDay?.[today]) return { ...rolled, eventsByDay, certifyStatus };
        return s;
      });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') reconcile(); };
    const timer = setInterval(reconcile, 30000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', reconcile);
    window.addEventListener('pageshow', reconcile);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('pageshow', reconcile);
    };
  }, [offlineHydrated]);`);
  copyModule();
  writeFileSync(path,app);
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) installLiveContinuity();
