// Keep receipt transaction, tender and balance roles separate in OCR and visual reads.
export const receiptAmountLabels = {
  total: 'GRAND TOTAL|NET TOTAL|FUEL TOTAL|TRANSACTION TOTAL|PURCHASE TOTAL|SALE TOTAL|ORDER TOTAL|CHECK TOTAL|TOTAL AMOUNT|TOTAL',
  amountPaid: 'AMOUNT PAID|TOTAL PAID|PAID AMOUNT|PAYMENT RECEIVED|PAID',
  amountDue: 'BALANCE DUE|AMOUNT DUE|TOTAL DUE|REMAINING BALANCE|OUTSTANDING BALANCE',
};
const money = '(?:(?:USD|EUR|GBP|CAD|AUD|CHF)\\s*)?[$€£]?\\s*\\d[\\d.,]*(?:\\s+(?:USD|EUR|GBP|CAD|AUD|CHF))?';
const amountRow = label => new RegExp('^\\s*(?:'+label+')(?=\\s|[:$€£])\\s*:?\\s*('+money+')\\s*$','id');
export const receiptAmountPattern = field => amountRow(receiptAmountLabels[field]);

// A quote can include surrounding rows or a wrapped label/value pair. A paid
// amount must be attached to its own printed label even when the grand total
// and the amount paid differ only by one leading digit.
export function receiptAmountQuoted(field, rawValue, quote) {
  if (!Object.hasOwn(receiptAmountLabels, field)) return true;
  const rows = String(quote).split(/[\r\n|]+/).map(s=>s.trim()).filter(Boolean);
  const normalized = value => value.replace(/\s+/g,'').toUpperCase();
  const labelOnly = new RegExp('^(?:'+receiptAmountLabels[field]+')\\s*:?$','i');
  return rows.some((row, i) => {
    const line = labelOnly.test(row) && rows[i+1] ? row+' '+rows[i+1] : row;
    const match = receiptAmountPattern(field).exec(line);
    if (!match) return false;
    const amount = normalized(match[1]);
    const raw = normalized(rawValue);
    // Allow the numeric span to omit a printed currency symbol or code.
    const number = value => value.replace(/^(?:USD|EUR|GBP|CAD|AUD|CHF)?[$€£]?/,'').replace(/(?:USD|EUR|GBP|CAD|AUD|CHF)$/,'');
    return amount === raw || raw === number(amount);
  });
}

const receiptHeading = /^(?:(?:sales|payment|transaction|customer|original|meal|restaurant|grocery|fuel|store)\s+)?receipt(?:\s*(?:#|no\.?|number)\s*:?\s*[\w-]+)?$|^customer copy$|^guest check$/i;
const businessWord = /\b(?:diner|grill|bistro|café|cafe|kitchen|restaurant|pizzeria|market|store|stop|station|shop|company|co\.?|llc|inc\.?|ltd\.?)\b/i;
const posContext = /^(?:\d+\s+\S|(?:server|table|invoice|receipt|transaction|order|date|guest check|subtotal|merchant id|sales receipt|customer copy)\b|\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4})/i;
const headerNoise = /^(?:thank you|welcome|copy|sale|subtotal|total|amount|balance|paid|visa|mastercard|change|cash|tender|payment|item|tax|tip|address|location|order|server|table|check|date|transaction|merchant|tel|phone|customer|invoice)\b/i;

export function receiptHeaderMerchant(lines) {
  const header=lines.filter(line=>line.text.trim()).slice(0,5);
  const pos=receiptHeading.test(header[0]?.text.trim() || '')?1:0;
  const line=header[pos],raw=line?.text.trim();
  if (!raw || raw.length>80 || !/\p{L}/u.test(raw) || /^[\d$€£#]/.test(raw)
    || /[:@=]|\bwww\.|\b[A-Z]{2}\s+\d{5}\b/i.test(raw) || headerNoise.test(raw) || receiptHeading.test(raw)) return null;
  if (!businessWord.test(raw) && !receiptHeading.test(header[pos+1]?.text.trim() || '') && !(posContext.test(header[pos+1]?.text.trim() || '') &&
    (pos===1 || header.slice(1).some(row=>receiptHeading.test(row.text.trim()))))) return null;
  const start=line.text.indexOf(raw);
  return {line,start,end:start+raw.length,supportMethod:'receipt_header'};
}

const numericDate='(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{4})';
const month='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const datePattern='('+numericDate+'|'+month+'\\.? \\d{1,2},? \\d{4}|\\d{1,2} '+month+' \\d{4})';
const time='(?:[ T,]+\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\s*[AP]M)?)?';
const dateLabel='(?:DOCUMENT|TRANSACTION|SALE|PURCHASE|RECEIPT)?\\s*DATE(?:\\s*(?:&|AND|/)\\s*TIME)?';
export const labeledReceiptDate = new RegExp('^\\s*'+dateLabel+'(?:\\s*:\\s*|\\s+)'+datePattern+time+'\\s*$','id');
const unlabelledDate = new RegExp('^\\s*'+datePattern+time+'\\s*$','id');
const usRegion=/\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|PR)[, ]+\d{5}(?:-\d{4})?\b/i;

export function receiptDateMatches(observation, explicit){
  const header=observation.lines.filter(line=>line.text.trim()).slice(0,10);
  const rows=explicit.length?explicit:header.flatMap(line=>{
    const date=unlabelledDate.exec(line.text);
    return date?[{observation,line,start:date.indices[1][0],end:date.indices[1][1],supportMethod:'receipt_header_date'}]:[];
  });
  // A printed US merchant address establishes the convention for an ambiguous
  // date. Without that evidence retain the literal candidate for review.
  const region=header.find(line=>usRegion.test(line.text));
  if(region)for(const row of rows){
    const raw=row.line.text.slice(row.start,row.end);
    const date=/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(raw);
    if(date&&Number(date[1])<=12){
      row.joinedValue=date[3]+'-'+date[1].padStart(2,'0')+'-'+date[2].padStart(2,'0');
      row.extraLabelLines=[...(row.extraLabelLines||[]),region];
      row.supportMethod='receipt_date_us_address';
    }
  }
  return rows;
}
