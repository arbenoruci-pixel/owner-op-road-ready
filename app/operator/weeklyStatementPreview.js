// Creating a preview and viewing an issued statement are separate actions.
// Keep the locked V1 PDF renderer unchanged. A preview must never claim payment.
import {buildWeeklyStatement as render,buildDriverStatement as renderDriver} from './weeklyStatement.js';

function requirePreviewDate(snapshot){
  if(!snapshot||typeof snapshot.weekEnd!=='string'||typeof snapshot.statementDate!=='string'||snapshot.statementDate<=snapshot.weekEnd)
    throw Error('A new weekly statement preview must use a statement date after the week closes.');
}

function requirePreview(snapshot){
  requirePreviewDate(snapshot);
  if(!snapshot||!['Preview','Draft','Reviewed'].includes(snapshot.status??'Draft'))
    throw Error('Issued or paid statements must be opened as existing statement copies.');
}

export async function buildWeeklyStatement(snapshot){
  requirePreview(snapshot);
  return render(snapshot);
}

export async function buildDriverStatement(snapshot,open){
  // Freight-week snapshots may carry an internal revision, not a display status.
  // The original driver-preview builder controls the Draft display status.
  if(['Paid','Issued','Issued · Not paid','Payment details pending','paid','issued'].includes(snapshot?.status))
    throw Error('Open the existing settlement instead of creating a new draft.');
  requirePreviewDate(snapshot);
  return renderDriver(snapshot,open);
}
