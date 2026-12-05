import {jurisdiction, mileagePeriod, numeric} from './core.js';
import {auditTruckKey} from './truckAuditInventory.js';

// This inventory evaluates references supplied by the selected account. It never writes source records.
const federal = section => ['49 CFR ' + section, 'https://www.ecfr.gov/current/title-49/section-' + section];
const IRP = ['IRP Plan §§1000, 1010', 'https://cdn.ymaws.com/www.irponline.org/resource/collection/849D5CCF-8986-4CF7-AA27-19413789F6EB/IRP_Agreement_-_Effective_10-1-2025.pdf'];
const IFTA = ['IFTA Procedures Manual P510, P540, P550', 'https://www.iftach.org/manuals/2026/PM/Procedures%20Manual%20-%2008-26-26.pdf'];
const articles = ['IFTA Articles of Agreement', 'https://www.iftach.org/manuals/2026/AA/Articles%20of%20Agreement%20-%2008-26-26.pdf'];
const exemption = ['FMCSA pre-2000 exception', 'https://www.fmcsa.dot.gov/regulations/hours-service/elds/when-does-pre-2000-model-year-exception-apply-1'];
const fuelRetention = 'Four years after the return due date or filing date, whichever is later. Preserve longer for applicable waivers, assessments and audit periods.';
const hosRetention = 'Six months from receipt. Keep records still required for another purpose under its own retention rule.';
const rule = (id, title, scope, flags, detail, retention, source) => ({
  id, title, scope, flags, detail, retention, sourceLabel: source[0], sourceUrl: source[1],
});
const groups = [
  {id: 'dot', title: 'DOT Safety', rules: [
    rule('dot-rods','Daily duty records','driver',['dot','rodsRequired'],
      'Check required days actually present, duty events, required form fields, total driver miles and driver certification. Verify applicable exceptions separately. A PDF date range alone cannot confirm each day.',
      hosRetention, federal('395.8')),
    rule('dot-support','Supporting records for duty time','driver',['dot','rodsRequired'],
      'Review records generated or received in normal business, including dispatch, BOL or equivalent itineraries, expenses, mobile communications and settlements. When more than eight qualify for a day, retain first, last and six others. Follow the additional toll-receipt rule for paper RODS. There is no universal signed POD per load requirement.',
      hosRetention, federal('395.11')),
    rule('dot-exemption','Basis for ELD exemption','truck',['dot','rodsRequired','eldExempt'],
      'Review the applicable exemption. For a pre-2000 claim, check the vehicle model year from the VIN or evidence of a pre-2000 engine. A model year of 2000 alone is insufficient. Keep applicable engine-change records at the carrier office.',
      'Keep the basis accessible for the period in which the exception is used.', exemption),
    rule('dot-eld','ELD records and separate backup','driver',['dot','rodsRequired','!eldExempt'],
      'For ELD-required operation, check retrievable ELD output, original and edited records and a backup on a separate device. A distance gateway establishes mileage only.',
      'Six months for ELD RODS and backup. Protect driver privacy.', federal('395.22')),
    rule('dot-dq','Driver qualification file','driver',['dot'],
      'Check the qualification file applicable to this driver, including the application, driving-record inquiries and reviews, medical qualification and road test or allowable equivalent.',
      'During employment and for three years thereafter. The records listed in §391.51(d) may be removed three years after execution.', federal('391.51')),
    rule('dot-maintenance','Vehicle maintenance records','truck',['dot','controlled30Days'],
      'For a vehicle under carrier control for 30 consecutive days, check unit identification, maintenance due dates, and dated inspections, repairs and maintenance.',
      'One year while under control and six months after the vehicle leaves carrier control.', federal('396.3')),
    rule('dot-inspection','Periodic inspection','truck',['dot'],
      'Check the inspection report identifying this unit and the inspection date. Verify annual inspection coverage across the selected dates; an uploaded repair invoice is insufficient.',
      'Keep the periodic inspection report for 14 months from its date.', federal('396.21')),
    rule('dot-roadside','Roadside inspection report','truck',['dot','roadsideInspectionIssued'],
      'When a roadside report was issued, check the report and any required correction and return certification.',
      'Twelve months from the inspection.', federal('396.9')),
    rule('dot-dvir','Defect inspection reports','truck',['dot','defectReportRequired'],
      'Check required defect reports and repair and review certifications when the property-carrier DVIR requirement applies. Confirm any applicable exception, including a carrier operating only one CMV.',
      'Three months from the date the report was prepared.', federal('396.11')),
    rule('dot-insurance','Proof of financial responsibility','carrier',['dot','forHire'],
      'Check the prescribed proof of coverage for the carrier and freight class, such as the MCS-90 endorsement when applicable. A standard insurance certificate by itself may be insufficient.',
      'Maintain the prescribed evidence in effect at the principal place of business.', federal('387.7')),
    rule('dot-drug','Drug and alcohol program records','driver',['dot','cdl'],
      'For covered drivers, verify restricted program records and applicable Clearinghouse queries, including the annual query. Keep test results in restricted storage. Use a non-sensitive compliance index or provider confirmation as the review reference.',
      'Retention varies by record type under §382.401. Keep the original with authorized program personnel.', federal('382.401')),
    rule('dot-accidents','Reportable accident register','carrier',['dot','reportableAccident'],
      'Check the register entry and required accident reports for each DOT-reportable event. The carrier-wide register can be referenced from each involved truck.',
      'Three years after the date of each accident.', federal('390.15')),
    rule('dot-ucr','Annual UCR registration','carrier',['ucrRequired'],
      'For a carrier subject to UCR, verify the fleet registration for the calendar year. Check the carrier once for all trucks.',
      'Check the registration for the year of operation.', ['UCR Plan', 'https://plan.ucr.gov/fee-brackets/']),
  ]},
  {id: 'irp', title: 'IRP registration', rules: [
    rule('irp-cab','Apportioned registration and cab card','truck',['irp'],
      'Check the unit, dates and registered weights on the credential, and the supporting registration, cost and weight records required by the base jurisdiction.',
      'Keep current credentials available. Keep underlying application records under the base-jurisdiction rules.', IRP),
    rule('irp-trips','Original trip or vehicle tracking records','truck',['irp'],
      'For trips, check unit, dates, origin and destination, route, odometer readings, total and jurisdiction distance. For GPS tracking, keep engine-on readings at least every 15 minutes with unit, timestamp, coordinates to four decimal places and ECM odometer. If no ECM odometer is available, keep the trip’s start/end dashboard or hubodometer readings. A jurisdiction summary alone leaves trip detail unverified.',
      '', IRP),
    rule('irp-totals','Unit and fleet distance summaries','truck',['irp'],
      'Check monthly unit distance by jurisdiction, monthly and quarterly fleet totals and reporting-period totals against the trip records and registration application. Include empty and loaded travel.',
      '', IRP),
    rule('irp-hvut','Heavy vehicle use tax proof','truck',['hvutProofRequired'],
      'When applicable, match this VIN to Schedule 1 of Form 2290 or other accepted proof. Check taxable gross weight, first highway use and any applicable suspension or exception.',
      'Keep applicable highway-use tax records under the IRS recordkeeping rule.', ['IRS Form 2290 instructions','https://www.irs.gov/instructions/i2290']),
  ]},
  {id: 'ifta', title: 'IFTA fuel tax', rules: [
    rule('ifta-credential','IFTA license and decals','truck',['ifta'],
      'Check the applicable license copy and unit decals or permitted temporary credentials for the dates of operation. Confirm the responsible licensee under the lease.',
      'Check credentials for the registration year and permitted grace period.', articles),
    rule('ifta-distance','Trip distance by jurisdiction','truck',['ifta'],
      'Check unit, total distance, distance by jurisdiction and original trips. If using vehicle tracking, retain machine-readable engine-on readings at least every ten minutes with timestamp, coordinates to four decimal places, unit and ECM odometer. If no ECM odometer is available, keep the trip’s start/end dashboard or hubodometer readings. A quarterly state total alone leaves source coverage unverified.',
      fuelRetention, IFTA),
    rule('ifta-fuel','Fuel used and tax-paid evidence','truck',['ifta'],
      'Check fuel by unit and type. For retail tax-paid credit, verify date, seller and address, gallons, type, price, vehicle and purchaser on acceptable evidence. Reconcile any bulk withdrawals. A week with no purchase can be supported by reconciled records.',
      fuelRetention, IFTA),
    rule('ifta-return','Carrier fuel tax return','carrier',['isIftaLicensee'],
      'Check the responsible licensee’s filed return for the period, including a zero-activity return when required. A worksheet or an exported mileage table does not establish filing. Check any approved annual filing or special deadline.',
      fuelRetention, articles),
  ]},
];

// Mileage identifies a state worth checking; eligibility and taxable miles need separate evidence.
const roadPrograms = [
  ['NY','nyHut','state-ny-hut','New York highway use tax',
    'Check the filing method and exemptions. The gross-weight threshold is over 18,000 lb. Under the elected unloaded method it is over 8,000 lb for a truck or over 4,000 lb for a tractor. Isolate toll-paid NY Thruway mileage. Review credentials, trip records and the returns due at the carrier’s filing frequency.',
    'NY Department of Taxation and Finance','https://www.tax.ny.gov/bus/hut/huidx.htm'],
  ['KY','kyKyu','state-ky-kyu','Kentucky weight-distance tax',
    'Check combined licensed weight over 59,999 lb, exemptions and temporary permits. Verify the unit’s Kentucky miles and the carrier’s quarterly KYU return; an open account must file even for zero travel.',
    'Kentucky Transportation Cabinet','https://drive.ky.gov/Motor-Carriers/Pages/KYU.aspx'],
  ['CT','ctHuf','state-ct-huf','Connecticut highway use fee',
    'Check gross weight of at least 26,000 lb, FHWA Class 8–13, applicable exemptions and public-road mileage. Confirm the permit and quarterly return. A registered carrier files for all quarters, including periods without operations.',
    'Connecticut Department of Revenue Services','https://portal.ct.gov/drs/businesses/highway-use-fee/huf'],
  ['NM','nmWdt','state-nm-wdt','New Mexico weight-distance tax',
    'Check declared gross weight over 26,000 lb, exemptions and the unit permit. Compare miles on New Mexico roads with the quarterly weight-distance return.',
    'New Mexico Motor Vehicle Division','https://www.mvd.newmexico.gov/commercial/commercial-vehicles/weight-distance/'],
  ['OR','orWeightMile','state-or-weightmile','Oregon weight-mile tax',
    'Check weight-mile enrollment, weight over 26,000 lb, applicable exemption or flat-fee treatment, and the carrier’s filing schedule. Compare Oregon operations with the monthly or elected quarterly report.',
    'Oregon Department of Transportation','https://www.oregon.gov/odot/MCT/Pages/File-Tax-Reports.aspx'],
];

function roadUseGroup(selection) {
  const states = new Set(), truck = auditTruckKey(selection.truck);
  if (!truck || !validPeriod(selection.period)) return null;
  for (const row of Array.isArray(selection.mileage) ? selection.mileage : []) {
    if (!row || auditTruckKey(row.truck) !== truck || !(numeric(row.miles) > 0)) continue;
    if (!(row.sourceDocumentId || row.documentId || row.sourceSha256) || !['motive_gateway','provider_report'].includes(row.mileageBasis)) continue;
    const dates = mileagePeriod(row);
    if (validPeriod(dates) && dates.start >= selection.period.start && dates.end <= selection.period.end) {
      states.add(jurisdiction(row.state || row.jurisdiction));
    }
  }
  const items = [];
  for (const [state,flag,id,title,detail,label,url] of roadPrograms) {
    if (!states.has(state) && selection.profile?.[flag] !== true) continue;
    const item = assess(rule(id,title,'carrier',[flag],detail,'Check the state’s recordkeeping and filing period for this account.',[label,url]),selection);
    if (item.expected === null) item.reason = 'An imported report shows unit mileage in '+state+'. Confirm weight, operation and account status before treating a filing as required.';
    items.push(item);
  }
  return items.length ? {id:'road-use',title:'State road-use programs',items} : null;
}

const njSources = [
  {label:'NJ administrative code §13:18-2.21',url:'https://www.law.cornell.edu/regulations/new-jersey/N-J-A-C-13-18-2-21'},
  {label:'NJ MVC carrier guide, records retention',url:'https://www.nj.gov/mvc/pdf/business/IRP_Carrier_Guide.pdf#page=36'},
];
const unknownFlag = {
  dot:'Confirm whether the vehicle or driver is subject to these federal motor-carrier safety rules.',
  rodsRequired:'Confirm whether daily RODS are required for the driver and period.',
  eldExempt:'Confirm whether an ELD exception applies for this operation.',
  controlled30Days:'Confirm whether the carrier controlled the unit for 30 consecutive days.',
  roadsideInspectionIssued:'Confirm whether a roadside inspection report was issued during the period.',
  defectReportRequired:'Confirm whether a defect requiring a DVIR was reported and the requirement applies.',
  forHire:'Confirm whether federal for-hire financial responsibility requirements apply.',
  cdl:'Confirm whether the driver performed CDL-required, DOT testing-covered work.',
  reportableAccident:'Confirm whether there was a DOT-reportable accident during the period.',
  ucrRequired:'Confirm whether the carrier is subject to UCR for the registration year.',
  irp:'Confirm apportioned registration for this unit and period.',
  hvutProofRequired:'Confirm whether Form 2290 proof applies to this unit and period.',
  ifta:'Confirm IFTA coverage and which licensee accounts for this unit under any lease.',
  isIftaLicensee:'Confirm whether this carrier is responsible for filing the IFTA return.',
};
const clean = value => String(value ?? '').trim();
const unit = value => clean(value).toUpperCase();
const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value + 'T00:00:00Z').toISOString().slice(0,10) === value;
const validPeriod = period => validDay(period?.start) && validDay(period?.end) && period.start <= period.end;

function applicability(flags, profile) {
  let unknown = '';
  for (const flag of flags) {
    const inverted = flag.startsWith('!');
    const field = inverted ? flag.slice(1) : flag;
    const value = profile[field];
    if (typeof value !== 'boolean') {
      if (!unknown) unknown = field;
    } else if (value === inverted) {
      return {expected:false, reason:'Outside the applicability confirmed for this selection.'};
    }
  }
  return unknown ? {expected:null, reason:unknownFlag[unknown]} : {expected:true};
}

function scopeMatches(item, entry, selection) {
  if (!entry || entry.ruleId !== item.id) return false;
  if (selection.carrierId && entry.carrierId !== selection.carrierId) return false;
  if (item.scope === 'truck') return Boolean(auditTruckKey(selection.truck)) && auditTruckKey(entry.truck) === auditTruckKey(selection.truck);
  if (item.scope === 'driver') return Boolean(clean(selection.driverId)) && entry.driverId === selection.driverId;
  // The caller supplies only evidence visible in the authenticated carrier account.
  return true;
}

// Adjacent reviewed intervals may jointly cover a quarter; a single missing day keeps it open.
function coverageProof(rows, period, ruleId) {
  const verified = rows.filter(row => row.status === 'verified' && clean(row.sourceRef));
  if (ruleId === 'ifta-return') {
    return verified.find(row => row.periodStart === period.start && row.periodEnd === period.end);
  }
  let next = Date.parse(period.start);
  const last = Date.parse(period.end);
  for (const row of verified.sort((a, b) => a.periodStart.localeCompare(b.periodStart))) {
    if (Date.parse(row.periodStart) > next) break;
    next = Math.max(next, Date.parse(row.periodEnd) + 86400000);
    if (next > last) return row;
  }
  return null;
}

function assess(base, selection) {
  const profile = selection.profile || {};
  const applies = applicability(base.flags, profile);
  const item = {...base, expected:applies.expected, state:'review', record:null};
  if (base.id === 'irp-trips' || base.id === 'irp-totals') {
    const nj = ['NJ','NEW JERSEY'].includes(unit(selection.baseJurisdiction));
    item.retention = nj
      ? 'NJ code specifies three years after credential expiration. NJ MVC’s guide directs five years after the registration year closes. Confirm before disposal.'
      : 'IRP Plan §1000 specifies three years after the registration year closes. Check the base jurisdiction for additional rules.';
    if (nj) item.additionalSources = njSources;
  }
  if (applies.expected !== true) {
    item.state = applies.expected === false ? 'notApplicable' : 'review';
    return {...item, reason:applies.reason};
  }
  const period = selection.period;
  if (!validPeriod(period)) return {...item, reason:'Select a valid date range to review coverage.'};
  if ((base.scope === 'truck' && !unit(selection.truck)) || (base.scope === 'driver' && !clean(selection.driverId))) {
    return {...item,reason:'Select the specific ' + base.scope + ' to check evidence.'};
  }
  if (base.id === 'ifta-return' && validDay(selection.today) && selection.today <= period.end) {
    return {...item, expected:false, reason:'The period is still open. Check the filed return after it closes.'};
  }
  const rows = (Array.isArray(selection.evidence) ? selection.evidence : []).filter(row => scopeMatches(base, row, selection) &&
    validPeriod({start:row.periodStart,end:row.periodEnd}) && row.periodStart <= period.end && row.periodEnd >= period.start);
  const verified = coverageProof(rows, period, base.id);
  // A documented gap on even one day contradicts a blanket confirmation of the full period.
  const missing = rows.find(row => row.status === 'missing' && (clean(row.note) || clean(row.sourceRef)));
  if (verified && missing) return {...item, reason:'Evidence and a recorded gap conflict. Reconcile their sources.', record:missing};
  if (missing) return {...item, state:'missing', reason:'The reviewed source records a specific gap.', record:missing};
  if (verified) {
    const open = validDay(selection.today) && period.end > selection.today;
    const timeSeries = ['dot-rods','dot-support','dot-eld','irp-trips','irp-totals','ifta-distance','ifta-fuel'];
    if (open && timeSeries.includes(base.id)) return {...item,reason:'Evidence is available to date. Coverage through the end of the period remains open.',record:verified};
    return {...item,state:'verified',reason:'Reviewed source covers this selection.',record:verified};
  }
  if (rows.length) return {...item,reason:'Some evidence is on file. Check the scope, dates and original before confirming full coverage.',record:rows[0]};
  return {...item,reason:'No reviewed evidence for this selection. Check the source before marking anything missing.'};
}

export function evaluateTruckAudit(selection = {}) {
  const rows = groups.map(({id,title,rules}) => ({id,title,items:rules.map(base => assess(base, selection))}));
  const roadUse = roadUseGroup(selection);
  if (roadUse) rows.push(roadUse);
  const items = rows.flatMap(group => group.items);
  const counts = {verified:0, missing:0, review:0, notApplicable:0};
  for (const item of items) counts[item.state]++;
  return {groups:rows, items, counts};
}
