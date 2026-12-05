import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

const read=file=>readFileSync(file,'utf8');
const hash=body=>createHash('sha256').update(body).digest('hex');
const screen='source/src/modules/logbook/DayLogScreen.jsx';
const panel='source/src/modules/logbook/LogCheckPanel.jsx';
const app='source/src/app/App.jsx';
const editor='source/src/modules/editor/EditEventSheet.jsx';
const lockPath='module-locks.v1.json';
const before='c024050139f8eec7e818e63594f07132fb1c35e6e6bae9291dd2c03e2a9069d8';
const after='7457af3adab52234628120973220b56eb495df21020f12e75e9449a454932e83';
function replace(source,anchor,replacement) {
  assert.equal(source.split(anchor).length,2,'Expected one location-review anchor: '+anchor.slice(0,100));
  return source.replace(anchor,()=>replacement);
}

const locks=JSON.parse(read(lockPath));
let daily=read(screen), checks=read(panel), shell=read(app), form=read(editor);
assert.equal(hash(daily),locks.files[screen],'Unexpected daily screen lock');
if (hash(daily)!==after) {
  assert.equal(hash(daily),before,'Unexpected daily screen input');
  daily=replace(daily,"    if (type === 'recordedCoverage') {",`    if (type === 'missingLocation' && target.day) {
      setActiveTab('log');
      onRoadGuardFix?.('OPEN_RECORDED_LOCATION',target);
      return;
    }
    if (type === 'recordedCoverage') {`);
  const oldStart=daily.indexOf("    if (!targetEventId && (type === 'missingLocation'");
  const next=daily.indexOf('    if (!targetEventId && target.startMin',oldStart);
  assert.ok(oldStart>=0 && next>oldStart);
  daily=daily.slice(0,oldStart)+daily.slice(next);
}
assert.equal(hash(daily),after,'Unexpected location-review screen output');
if (!checks.includes('import {locationWarnings}')) {
  checks=replace(checks,"import { recordedCoverage }","import {locationWarnings} from '../../core/compliance/recordedLocationReview.js';\nimport { recordedCoverage }");
  checks=replace(checks,'  if (warning?.recordedCoverage)', '  if (warning?.locationTarget) return warning.locationTarget;\n  if (warning?.recordedCoverage)');
  checks=replace(checks,'result.warnings = [...result.warnings,',`result.warnings = [...result.warnings.filter(w=>!/^\\d+ event\\(s\\) missing city\\/state\\.$/.test(w.text)),
    ...locationWarnings(state,clock),`);
  checks=replace(checks,'const exact = target?.startMin != null','const exact = !w.locationTarget && target?.startMin != null');
  checks=replace(checks,"<b>{target ? 'Show'","<b>{w.locationTarget?.canEdit === false ? 'Open day' : target ? 'Show'");
}
if (!shell.includes('import {openRecordedLocation}')) {
  shell=replace(shell,'import {activeDutyDriver,', "import {openRecordedLocation} from '../core/compliance/recordedLocationReview.js';\nimport {activeDutyDriver,");
  const guard="  function applyRoadGuardFix(action, payload = {}) {\n    if (!action) return;";
  shell=replace(shell,guard,guard+`
    if (action === 'OPEN_RECORDED_LOCATION') {
      setState(current=>openRecordedLocation(current,payload));
      return;
    }`);
  const command='      const command = {day:patch.day,id,patch:patch.patch,expected:patch.expected,expectedRows:patch.expectedRows};';
  shell=replace(shell,command,"      if (patch.reviewDriver && (activeDutyDriver(state)!==patch.reviewDriver || state.activeDay!==patch.day)) return false;\n"+command);
  const apply='        const result = applyLogbookEditorEdit(current,command);';
  shell=replace(shell,apply,"        if (patch.reviewDriver && (activeDutyDriver(current)!==patch.reviewDriver || current.activeDay!==patch.day)) return current;\n"+apply);
}
if (!form.includes('import MissingLocationFields')) {
  form=replace(form,'import DutyForm,', "import MissingLocationFields from '../../shared/duty/MissingLocationFields.jsx';\nimport DutyForm,");
  const day='  const dayV110 = logbookContext.activeDay;';
  form=replace(form,day,day+`
  const review=logbookContext.sheet?.reviewLocation;
  const locationReview=review?.day===dayV110 && review?.eventId===event.id ? review : null;`);
  const projected='formStateFromEvent(projectedV110.find(e=>e.id===event.id) || event)';
  const snapshot="formStateFromEvent(locationReview ? {...(projectedV110.find(e=>e.id===event.id) || event),city:initialRawV110.city,state:initialRawV110.state} : (projectedV110.find(e=>e.id===event.id) || event))";
  assert.equal(form.split(projected).length,3);
  form=form.replaceAll(projected,snapshot);
  form=replace(form,'__logbookEditorV110:true,day:dayV110,expected:', '__logbookEditorV110:true,day:dayV110,reviewDriver:locationReview?.driver,expected:');
  form=replace(form,'    location={<EditorLocationFields', `    location={locationReview ? <MissingLocationFields fields={locationReview.fields}
          city={city} state={state} onCity={setCity} onState={setState} /> : <EditorLocationFields`);
}
for (const [name,dest] of [
  ['recordedLocationReview.js','source/src/core/compliance/recordedLocationReview.js'],
  ['MissingLocationFields.jsx','source/src/shared/duty/MissingLocationFields.jsx'],
]) copyFileSync(new URL('./'+name,import.meta.url),dest);
for (const [file,body] of [[screen,daily],[panel,checks],[app,shell],[editor,form]]) writeFileSync(file,body);
locks.files[screen]=after;
writeFileSync(lockPath,JSON.stringify(locks,null,2)+'\n');
