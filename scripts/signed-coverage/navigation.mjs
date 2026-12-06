import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = 'source/src/app/App.jsx';
let source = fs.readFileSync(app,'utf8');
function patch(before, after) {
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, 'Signed review navigation anchor changed: ' + before);
  source = source.replace(before, () => after);
}

// The review belongs to the current navigation only. Keep it out of saved
// logbook state so switching drivers or reopening a day cannot replay it.
patch('  const [linkedGapReview,setLinkedGapReview] = useState(null);',
  `  const [linkedGapReview,setLinkedGapReview] = useState(null);
  const [signedReview,setSignedReview] = useState(null);
  const showingSignedReview = signedReview && state.view === 'day' &&
    signedReview.day === state.activeDay && signedReview.driver === state.activeDriverId;
  React.useEffect(() => {
    if (signedReview && !showingSignedReview) setSignedReview(null);
  }, [signedReview, showingSignedReview]);`);
patch('  function openDay(day) {',
  `  function openDay(day, options) {
    const findingId = options?.signedFindingId;
    setSignedReview(findingId ? {day, findingId, driver:state.activeDriverId} : null);`);
patch('      <DayLogScreen\n', '      <DayLogScreen\n        signedReviewRequest={showingSignedReview ? signedReview : null}\n');
fs.writeFileSync(app,source);
