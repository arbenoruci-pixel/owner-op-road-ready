// Node only. A Relay workbook describes the carrier's invoice, not a bank
// deposit or proof that the selected driver performed all of the work.
import { columns, readRelayWorkbookRows, reportDate } from './report-import.js';
import { parseUSDCents } from './intake-contract.js';

const parts = ['base rate', 'fuel surcharge', 'tolls', 'detention', 'tonu', 'others'];
const zero = () => ({grossCents:0, baseCents:0, fuelCents:0, tonuCents:0, otherCents:0});
const amounts = Object.keys(zero());
const label = value => value.trim().toLowerCase().replace(/[:*]+$/, '').trim().replace(/\s+/g,' ');
const fail = message => { throw new Error(message); };

function identifier(value) {
  if (!/^[A-Z0-9][A-Z0-9-]{0,79}$/i.test(value)) fail('Missing or invalid Relay ID.');
  return value.toUpperCase();
}

function addAmounts(target, source) {
  for (const key of amounts) {
    target[key] += source[key];
    if (!Number.isSafeInteger(target[key]) || target[key] > 100000000000) fail('Relay amount outside supported range.');
  }
}

function workPeriod(text) {
  const match = /^([A-Za-z]{3}) (\d{1,2})(?:, (\d{4}))?\s*[-–—]\s*(?:([A-Za-z]{3}) )?(\d{1,2}), (\d{4})$/.exec(text);
  if (!match) fail('Missing or invalid Relay work period.');
  const [,from,first,year,to=from,last,endYear] = match;
  const periodEnd = reportDate(`${to} ${last}, ${endYear}`);
  const periodStart = reportDate(`${from} ${first}, ${year || (+endYear - Number(from === 'Dec' && to === 'Jan'))}`);
  if (new Date(periodStart).getUTCDay() !== 0 || Date.parse(periodEnd) - Date.parse(periodStart) !== 6 * 86400000)
    fail('Relay work period must run from Sunday through Saturday.');
  return {periodStart, periodEnd};
}

function readSummary(rows) {
  const compact = rows.map(row => row.map(cell => cell.trim()).filter(Boolean));
  function field(name, required=true) {
    const values = [];
    for (const row of compact) row.forEach((value, i) => {
      if (label(value) === name) values.push(row[i + 1]);
    });
    if (!values.length && !required) return null;
    if (values.length !== 1 || !values[0]) fail('Payment Summary requires one ' + name + '.');
    return values[0];
  }
  const invoiceId = identifier(field('invoice #'));
  const carrier = field('carrier');
  if (carrier.length > 120 || !/[a-z]/i.test(carrier) || /[\x00-\x1F:]/.test(carrier)) fail('Invalid Relay carrier.');
  const grossCents = parseUSDCents(field('invoice total'));
  if (grossCents <= 0) fail('Relay invoice total must be positive.');
  for (const row of compact) {
    const key = label(row[0]);
    if (['adjustments','advanced fuel purchase','advanced fuel purchase reconciliation','adjustment & deductions total'].includes(key)
        && parseUSDCents(row.at(-1)) !== 0) fail('Relay adjustments or fuel advances require manual review.');
    if (key === 'total') {
      // Some Relay exports serialize the final Money object with localized formatting.
      const total = /^\{amount=([\d.]+), formattedAmount=[^{}]*\}$/.exec(row[1])?.[1] ?? row[1];
      if (row.length !== 2 || parseUSDCents(total) !== grossCents) fail('Payment Summary totals do not match.');
    }
  }
  return {invoiceId, carrier, grossCents, ...workPeriod(field('work period')),
    drivers:[field('driver name',false),field('driver',false)], driverId:field('driver id',false), compact};
}

// The Load Board summary counts paid trips once, irrespective of the number
// of load IDs in the trip. A cancelled standalone load appears under Singles.
function checkCategories(rows, items) {
  const heading = rows.find(row => label(row[0]) === 'item');
  if (!heading || !/^item,completed,cancelled,base,access?orials,total$/.test(heading.map(label).join(',')))
    fail('Unsupported Relay Load Board summary.');
  for (const [key,type] of [['trips','trip'],['single loads','single'],['blocks','block']]) {
    const groups = items.filter(item => item.type === type ||
      (item.type === 'tonu' && (item.cancelledTrip ? 'trip' : 'single') === type));
    const rowsForType = rows.filter(row => label(row[0]) === key);
    if (!rowsForType.length && !groups.length) continue;
    if (rowsForType.length !== 1 || rowsForType[0].length !== 6) fail('Missing or duplicate Relay ' + key + ' summary.');
    const [,completed,cancelled,base,extras,gross] = rowsForType[0];
    const count = groups.filter(item => item.type === type).length;
    const total = zero();
    for (const group of groups) addAmounts(total,group);
    if (![completed,cancelled].every(n => /^\d+(?:\.0+)?$/.test(n)) || +completed !== count ||
        +cancelled !== groups.length - count || parseUSDCents(base) !== total.baseCents ||
        parseUSDCents(extras) !== total.grossCents - total.baseCents || parseUSDCents(gross) !== total.grossCents)
      fail('Payment Summary and Payment Details disagree on ' + key + '.');
  }
}

function lineAmounts(get) {
  const cents = parts.map(key => parseUSDCents(get(key) || '0'));
  const grossCents = parseUSDCents(get('gross pay'));
  if (cents.some(c => c < 0)) fail('Negative Relay corrections require manual review.');
  if (cents.reduce((sum,c) => sum + c, 0) !== grossCents) fail('Relay component total mismatch.');
  const [baseCents,fuelCents,tolls,detention,tonuCents,others] = cents;
  return {baseCents,fuelCents,tonuCents,otherCents:tolls + detention + others,grossCents};
}

export function parseRelayWorkbook(bytes) {
  const {summary,details} = readRelayWorkbookRows(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  // A shared string may be referenced repeatedly even in a small ZIP.
  let textSize = 0;
  for (const row of [...summary,...details]) for (const value of row) {
    textSize += value.length;
    if (value.length > 16384 || textSize > 16*1024*1024) fail('Relay workbook text limit exceeded.');
  }
  const {invoiceId,carrier,periodStart,periodEnd,grossCents,drivers,driverId,compact} = readSummary(summary);
  const read = columns(details,['invoice number','block id','trip id','load id','end date','route','item type','gross pay',...parts]);
  const groups = new Map(), parents = new Set(), loadIds = new Set(), names = new Set();
  function noteDriver(name) {
    if (!name) return;
    if (name.length > 100 || /[\x00-\x1F:]/.test(name)) fail('Invalid Relay driver name.');
    names.add(name.toLowerCase().replace(/\s+/g,' '));
    if (names.size > 1) fail('Multiple drivers in Relay report. Review the original before assigning it.');
  }
  drivers.forEach(noteDriver);
  const driverIds = new Set(driverId ? [identifier(driverId)] : []);
  const total = zero();
  let completedCount = 0, footer = null, paymentFooter = null;
  for (const row of details.slice(1)) {
    const get = key => read(row,key);
    if (!get('invoice number')) {
      const cells = row.filter(cell => cell.trim());
      if (cells.length === 1 && get('gross pay') && footer === null) {
        footer = parseUSDCents(get('gross pay'));
        continue;
      }
      // Relay also labels a scheduled invoice payment as "Pending <date>".
      // Both are non-payable footer metadata; neither records driver payment.
      const payment = /^(Paid|Pending) (.+)$/i.exec(get('others'));
      if (cells.length === 1 && payment && !paymentFooter) {
        paymentFooter = {status:payment[1].toLowerCase(),date:reportDate(payment[2])};
        continue;
      }
      fail('Unrecognized Relay footer or missing invoice number.');
    }
    if (footer !== null || paymentFooter) fail('Unexpected Relay rows after the footer.');
    if (identifier(get('invoice number')) !== invoiceId) fail('Relay invoice numbers do not match.');
    noteDriver(get('driver name'));
    noteDriver(get('driver'));
    if (get('driver id')) driverIds.add(identifier(get('driver id')));
    if (driverIds.size > 1) fail('Multiple driver IDs in Relay report. Review the original before assigning it.');
    if (/^team/i.test(get('operator type'))) fail('Team loads require manual driver review.');
    const date = reportDate(get('end date'));
    if (date < periodStart || date > periodEnd) fail('Relay end date outside the invoice work period.');
    const block = get('block id') && identifier(get('block id'));
    const trip = get('trip id') && identifier(get('trip id'));
    const load = get('load id') && identifier(get('load id'));
    if (block && trip) fail('Nested Relay blocks and trips require manual review.');
    const kind = get('item type').toUpperCase();
    // A cancelled tour has a Trip ID only. Keep it in the TONU breakdown
    // while reconciling the cancellation against Trips in Payment Summary.
    const cancelledTrip = /^(?:TOUR|TRIP) - CANCEL(?:L)?ED$/.test(kind);
    const cancelled = cancelledTrip || /^(?:LOAD - )?(?:CANCELLED|CANCELED|TONU)$/.test(kind);
    const line = lineAmounts(get);
    const route = get('route');
    if (route.length > 300 || /[\x00-\x1F]/.test(route)) fail('Invalid Relay route.');
    if (cancelled) {
      const validId = cancelledTrip ? trip && !load : load && !trip;
      if (!validId || block || !line.tonuCents || line.tonuCents !== line.grossCents)
        fail('Unsupported cancellation. Review the TONU amount and trip or load ID.');
    } else if (line.tonuCents || (load ? kind !== 'LOAD - COMPLETED' :
        trip ? !/^(TOUR|TRIP) - COMPLETED$/.test(kind) : !block || kind !== 'BLOCK - COMPLETED')) {
      fail('Unsupported Relay item type or missing load ID.');
    }
    const type = cancelled ? 'tonu' : trip ? 'trip' : block ? 'block' : 'single';
    const id = trip || block || load;
    const item = groups.get(id) || {type,id,date,route:'',...zero(),loads:[]};
    if (item.type !== type) fail('Conflicting Relay identifiers.');
    if (load) {
      if (loadIds.has(load) || parents.has(load)) fail('Duplicate Relay load ID.');
      loadIds.add(load);
      if (!cancelled) completedCount++;
      if (trip || block) item.loads.push({id:load,route,date,grossCents:line.grossCents});
      else item.route = route;
    } else {
      if (parents.has(id) || loadIds.has(id)) fail('Duplicate Relay trip or block ID.');
      parents.add(id);
      if (cancelledTrip) item.cancelledTrip = true;
      item.route = route;
    }
    if (date > item.date) item.date = date;
    addAmounts(item,line);
    addAmounts(total,line);
    groups.set(id,item);
  }
  if (driverIds.size && !names.size) fail('Relay has a driver ID without a name. Verify the driver manually.');
  const items = [...groups.values()];
  if (total.grossCents !== grossCents || (footer !== null && footer !== grossCents)) fail('Relay invoice does not reconcile to Payment Details.');
  for (const item of items) {
    if (item.type !== 'trip' && item.type !== 'block') continue;
    if (!parents.has(item.id) || !item.loads.length) fail('Incomplete Relay trip or block. Check its parent and load IDs.');
    if (!item.route) item.route = item.loads.map(load => load.route).filter(Boolean).join(' / ');
  }
  checkCategories(compact,items);
  const count = type => items.filter(item => item.type === type).length;
  return {invoiceId,carrier,periodStart,periodEnd,...total,completedCount,tripCount:count('trip'),
    singleCount:count('single'),tonuCount:count('tonu'),blockCount:count('block'),
    driverName:[...names][0] || null,requiresDriverConfirmation:!names.size,items};
}
