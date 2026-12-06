import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';

function patch(file, before, after) {
  const source = fs.readFileSync(file, 'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, 'Signed coverage anchor changed in ' + file + ': ' + before.slice(0,80));
  fs.writeFileSync(file, source.replace(before, () => after));
}

const screen = 'source/src/modules/logbook/DayLogScreen.jsx';
const log = 'source/src/modules/logbook/LogCheckPanel.jsx';
const dot = 'source/src/core/dot/dotOfficerCheckEngine.js';
const lockFile = 'module-locks.v1.json';
const locks = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
const screenHash = () => createHash('sha256').update(fs.readFileSync(screen)).digest('hex');
const before = '3aa1004181859a6847e17524af2917c9b0548e4d936c22d9c205ac3c9a8d082d';
const after = 'bf52847d9166aa95149025920b800a33ea01655b16b63659ccee6248c4f9e094';
assert.ok([before, after].includes(locks.files[screen]), 'Unexpected daily screen lock');
assert.ok([locks.files[screen], after].includes(screenHash()), 'Unexpected daily screen source');

fs.copyFileSync(new URL('./recordReview.js', import.meta.url), 'source/src/core/compliance/recordReview.js');
patch(dot, "import {additionalSignedWindowRanges}",
  "import {withSignedRecordReview} from '../compliance/recordReview.js';\nimport {additionalSignedWindowRanges}");
patch(dot, 'function buildCoverageIssues(state, day, rawCoverageResult = null)',
  'function buildCoverageIssues(state, day, rawCoverageResult, signedFindings)');
patch(dot, `    .filter(issue => String(issue.code || issue.id || '') !== 'future_day')
    .map(issue => makeIssue('coverage', issue));
  return group ? [makeIssue('coverage', group), ...remainder] : remainder;`,
  `    .filter(issue => String(issue.code || issue.id || '') !== 'future_day');
  const current = group ? [group, ...remainder] : remainder;
  return withSignedRecordReview(day, current, signedFindings).map(issue => makeIssue('coverage', issue));`);
patch(dot, "'Log coverage', buildCoverageIssues(state, day, rawCoverageResult)",
  "'Log coverage', buildCoverageIssues(state, day, rawCoverageResult, signedFindings)");

patch(log, "import { recordedCoverage }",
  "import {withSignedRecordReview} from '../../core/compliance/recordReview.js';\nimport { recordedCoverage }");
patch(log, '  const coverage = recordedCoverage(state, state.activeDay, clock.at);',
  `  const coverage = recordedCoverage(state, state.activeDay, clock.at);
  const coverageIssues = withSignedRecordReview(state.activeDay, coverage?.issues || [], signedFindings);`);
patch(log, `...(coverage?.issues || []).map(issue => ({
    severity:'high', text:issue.title + ': ' + issue.detail, recordedCoverage:issue,
  }))`,
  `...coverageIssues.map(issue => {
      const text = issue.title + ': ' + issue.detail;
      return issue.fixAction === 'SHOW_SIGNED_RECORD'
        ? {...issue, signedEvidence:true, severity:'medium', text}
        : {severity:'high', text, recordedCoverage:issue};
    })`);
patch(log, 'coverage?.issues.length ? coverage.issues.map(', 'coverageIssues.length ? coverageIssues.map(');
patch(log, "<b>{w.locationTarget?.canEdit === false ? 'Open day' : target ? 'Show' : actionLabelForWarning(w, target)}</b>",
  "<b>{w.fixAction === 'SHOW_SIGNED_RECORD' ? w.actionLabel : w.locationTarget?.canEdit === false ? 'Open day' : target ? 'Show' : actionLabelForWarning(w, target)}</b>");

patch(screen, 'import {signedDayWindowFindings}', 'import {signedDayAuditFindings}');
patch(screen, '  state, liveCurrent, events, selectedEvent, onBack, onHome, onOpenDay,',
  '  state, signedReviewRequest, liveCurrent, events, selectedEvent, onBack, onHome, onOpenDay,');
patch(screen, 'useMemo(() => signedDayWindowFindings(state,state.activeDay,clockV110.at)',
  'useMemo(() => signedDayAuditFindings(state,state.activeDay,clockV110.at)');
patch(screen, '  const liveMinuteV1036 = clockV110.minute;',
  `  const [signedReview, setSignedReview] = useState(signedReviewRequest);
  const signedReviewRef = useRef(null);
  const reviewRecord = signedReview?.day === state.activeDay
    ? signedFindings.find(item => item.code === 'records' && item.id === signedReview.findingId)
    : null;
  useEffect(() => {
    setSignedReview(signedReviewRequest);
    if (signedReviewRequest?.day === state.activeDay) setActiveTab('log');
  }, [state.activeDay, signedReviewRequest?.day, signedReviewRequest?.findingId]);
  useEffect(() => {
    if (!reviewRecord || !signedReviewRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      signedReviewRef.current?.focus({preventScroll:true});
      signedReviewRef.current?.scrollIntoView({block:'center'});
    });
    return () => window.cancelAnimationFrame(frame);
  }, [signedReview, reviewRecord?.id]);
  const liveMinuteV1036 = clockV110.minute;`);
patch(screen, "    if (action === 'SHOW_SIGNED_HOS_RANGE') {",
  `    if (action === 'SHOW_SIGNED_RECORD') {
      setActiveTab('log');
      setSignedReview({day:issue.day, findingId:issue.id});
      return;
    }
    if (action === 'SHOW_SIGNED_HOS_RANGE') {`);
patch(screen, '    if (target.signedEvidence) {',
  `    if (target.fixAction === 'SHOW_SIGNED_RECORD') {
      handleDotOfficerIssue(target);
      return;
    }
    if (target.signedEvidence) {`);
patch(screen, '          <LogCheckPanel signedFindings={signedFindings}',
  `          {reviewRecord && (
            <section className="hos-warning medium" aria-label="Signed record comparison" tabIndex={-1} ref={signedReviewRef}>
              <strong>Signed log · {reviewRecord.date}</strong>
              <p>{reviewRecord.title} · {reviewRecord.detail}</p>
              {gapReview && <>
                <strong>Current log</strong>
                <p>{gapReview.issues.length
                  ? gapReview.issues.map(issue => issue.title + ': ' + issue.detail).join(' · ')
                  : 'No gaps in the displayed timeline.'}</p>
              </>}
              <button type="button" onClick={() => setSignedReview(null)}>Close</button>
            </section>
          )}
          <LogCheckPanel signedFindings={signedFindings}`);

assert.equal(screenHash(), after, 'Reviewed signed coverage screen transformation changed');
locks.files[screen] = after;
fs.writeFileSync(lockFile, JSON.stringify(locks, null, 2) + '\n');
