const VENDOR = 'support@mudflapinc.com';
const RECEIPT_SUBJECT = /^Your Mudflap receipt for (\S[^\r\n]*)$/i;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function address(person) {
  return String(person?.emailAddress?.address || '').trim().toLowerCase();
}

export function isMudflapReceipt(message) {
  const from = message?.from ?? message?.sender;
  return address(from) === VENDOR &&
    (!message.sender || address(message.sender) === VENDOR) &&
    RECEIPT_SUBJECT.test(String(message.subject || '').trim());
}

const namedEntities = {nbsp:' ', amp:'&', quot:'"', apos:"'", lt:'<', gt:'>', bull:'•', middot:'·', num:'#', dollar:'$'};

function linesOf(body) {
  if (typeof body?.content !== 'string' || body.content.length > 500000) throw Error('receipt_body');
  let text = body.content;
  if (body.contentType?.toLowerCase() === 'html') {
    text = text.replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(?:br\b[^>]*|\/(?:td|th|tr|div|p|li|table)\s*)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ');
  }
  return text.replace(/&(#[0-9]+|#x[\da-f]+|\w+);/gi, (original, key) => {
    if (key[0] !== '#') return namedEntities[key.toLowerCase()] ?? original;
    const n = /^#x/i.test(key) ? parseInt(key.slice(2),16) : Number(key.slice(1));
    return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  }).replace(/\*\*/g, '').split(/[\r\n\t|]+/).map(line => line.replace(/[\s\u200b]+/g, ' ').trim())
    .filter(line => line && !/^[-: ]+$/.test(line));
}

// The same Outlook body can arrive as a table, plain text, or Markdown table cells.
function field(lines, label, code, optional = false) {
  const pattern = new RegExp('^' + label + '(?=\\s|:|$)\\s*:?\\s*(.*)$', 'i');
  const values = [];
  for (let i = 0; i < lines.length; i++) {
    const match = pattern.exec(lines[i]);
    if (match) values.push(match[1] || lines[i + 1] || '');
  }
  if (optional && !values.length) return null;
  if (values.length !== 1 || !values[0]) throw Error(code);
  return values[0];
}

function purchaseDay(value) {
  const match = /^(?:(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?),?\s+)?([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(value);
  if (!match) throw Error('purchase_date');
  const month = MONTHS.findIndex(m => m.toLowerCase() === match[1].toLowerCase());
  const day = Number(match[2]), year = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day));
  if (month < 0 || year < 2000 || date.getUTCMonth() !== month || date.getUTCDate() !== day)
    throw Error('purchase_date');
  return date.toISOString().slice(0,10);
}

// Never infer the charge time from an email arrival, stop address, or truck.
// Date-only receipts still file normally. Monday finance waits for review.
function purchaseInstant(lines, day) {
  let raw;
  try {raw = field(lines,'PURCHASE TIME','purchase_time',true);} catch {return null;}
  const match=/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*(AM|PM)?\s*(UTC|Z|[ECMP][SD]T|[+-](?:0\d|1[0-4]):?[0-5]\d)$/i.exec(raw||'');
  if (!match) return null;
  const [,h,m,s='00',ampm,zone]=match;
  let hour=Number(h);
  if (ampm) {
    if (hour<1||hour>12) return null;
    hour=hour%12+(ampm.toUpperCase()==='PM'?12:0);
  } else if (hour>23) return null;
  const offsets={UTC:'Z',Z:'Z',EDT:'-04:00',EST:'-05:00',CDT:'-05:00',CST:'-06:00',
    MDT:'-06:00',MST:'-07:00',PDT:'-07:00',PST:'-08:00'};
  const offset=offsets[zone.toUpperCase()] || zone.replace(/^([+-]\d\d)(\d\d)$/,'$1:$2');
  if (offset==='-00:00') return null;
  return day+'T'+String(hour).padStart(2,'0')+':'+m+':'+s+offset;
}

function cents(value) {
  const m = /^\$\s*((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})$/.exec(value);
  if (!m) throw Error('total_charged');
  const result = Number(m[1].replace(/,/g,'')) * 100 + Number(m[2]);
  if (!Number.isSafeInteger(result) || result <= 0 || result > 2147483647) throw Error('total_charged');
  return result;
}

const PRODUCT = /^(?:(?:ON[- ]ROAD |OFF[- ]ROAD |PREMIUM )?DIESEL|REEFER|(?:BULK )?DEF|DIESEL EXHAUST FLUID|UNLEADED|GASOLINE|BIODIESEL|ULTRA LOW|ULSD|#\d DIESEL)\b/i;

function receiptProducts(lines) {
  const products = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^GALLONS(?=\s|:|$)\s*:?\s*(.*)$/i.exec(lines[i]);
    if (!match) continue;
    const name = lines[i - 1] || '';
    const value = match[1] || lines[i + 1] || '';
    if (!PRODUCT.test(name) || name.length > 100) throw Error('fuel_product');
    if (!/^\d{1,4}(?:\.\d{1,3})?$/.test(value) || Number(value) <= 0) throw Error('gallons');
    const kind = /^(?:BULK )?DEF\b|^DIESEL EXHAUST FLUID\b/i.test(name) ? 'def'
      : /REEFER/i.test(name) ? 'reefer' : 'motor_fuel';
    products.push({name, kind, gallons: Number(value)});
  }
  if (!products.length) throw Error('gallons');
  return products;
}

function receiptLocation(lines, merchant) {
  const start = lines.findIndex(line => /^You made a purchase at the following stop:?$/i.test(line));
  const name = lines[start + 1];
  if (start < 0 || !name || merchant.toLowerCase() !== name.toLowerCase()) throw Error('fuel_stop');
  // Address lines fall between the merchant and the first product/quantity line.
  const address = [name];
  for (const line of lines.slice(start + 2, start + 6)) {
    if (PRODUCT.test(line) || /^GALLONS\b/i.test(line)) break;
    if (/^\w[\w ]+\s*:$/.test(line) || line.length > 220) break;
    address.push(line);
  }
  return address.join(', ');
}

function maskedPayment(value) {
  if (!value) return null;
  const m = /^(MASTERCARD|MASTER CARD|VISA|DISCOVER|AMERICAN EXPRESS|AMEX)\s+(?:(?:[•·*x]\s*){2,}|ending (?:in|with)\s+)(\d{4})$/i.exec(value);
  if (!m) return null;
  return {brand:m[1].toUpperCase().replace('MASTER CARD','MASTERCARD').replace('AMERICAN EXPRESS','AMEX'), last4:m[2]};
}

export function parseMudflapReceipt(message) {
  if (!isMudflapReceipt(message)) throw Error('receipt_sender_or_subject');
  const lines = linesOf(message.body);
  // A refund, a correction, or an authorization must be reconciled with the original transaction.
  if (/\b(?:refund(?:ed)?|reversal|reversed|voided|corrected receipt|receipt correction|authorization (?:only|hold)|pending authorization)\b/i.test([message.subject,...lines].join('\n')))
    throw Error('receipt_correction_or_hold');
  const purchaseDate = purchaseDay(field(lines, 'PURCHASE DATE', 'purchase_date'));
  const purchasedAt = purchaseInstant(lines, purchaseDate);
  const transactionId = field(lines, 'TRANSACTION ID', 'transaction_id').toUpperCase();
  if (!/^T\d{6,24}$/.test(transactionId)) throw Error('transaction_id');
  const purchasedBy = field(lines, 'PURCHASED BY', 'purchased_by');
  if (!/^[\p{L}][\p{L}\p{M}'’. -]{1,98}[\p{L}\p{M}.]$/u.test(purchasedBy)) throw Error('purchased_by');
  const truckNumber = field(lines, 'Truck\\s*#', 'truck_number');
  if (!/^[\da-z][\da-z-]{0,24}$/i.test(truckNumber)) throw Error('truck_number');
  const products = receiptProducts(lines);
  // DEF is measured in gallons too; keep it separate from actual fuel.
  const fuelMillis = products.reduce((sum, item) => sum + (item.kind === 'def' ? 0 : Math.round(item.gallons * 1000)), 0);
  const defMillis = products.reduce((sum, item) => sum + (item.kind === 'def' ? Math.round(item.gallons * 1000) : 0), 0);
  const merchant = RECEIPT_SUBJECT.exec(message.subject.trim())[1].trim();
  return {
    purchaseDate, ...(purchasedAt?{purchasedAt}:{}), transactionId, purchasedBy, truckNumber,
    amountCents: cents(field(lines, 'TOTAL CHARGED', 'total_charged')),
    gallons: fuelMillis / 1000, defGallons: defMillis / 1000, products,
    location: receiptLocation(lines, merchant),
    paymentMethod: maskedPayment(field(lines, 'PAYMENT METHOD', 'payment_method', true)),
  };
}
