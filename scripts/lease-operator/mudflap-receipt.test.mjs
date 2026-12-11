import test from 'node:test';
import assert from 'node:assert/strict';
import {isMudflapReceipt, parseMudflapReceipt} from '../../supabase/functions/rr-fuel-email-import/mudflap-receipt.js';

const merchant = 'Sample Travel Center #13';
const fields = [
  ['PURCHASE DATE','Mon, December 07, 2026'], ['TRANSACTION ID','T123456789'],
  ['PURCHASED BY','Sample Driver'], ['Truck #:', '0012'],
  ['You made a purchase at the following stop:'], [merchant], ['21 Sample Avenue'],
  ['Test City, TX, 75000'], ['DIESEL #2 WINTERIZED'], ['GALLONS','100.125'],
  ['TOTAL','$430.00'], ['SUBTOTAL','$430.00'], ['CHARGED','$395.50'],
  ['PAYMENT METHOD','MASTERCARD •••• 1234'], ['TOTAL CHARGED','$395.50'],
];

function message(rows = fields, format = 'text') {
  const text = rows.map(r => r.join('\t')).join('\n');
  const html = '<html><head><title>Sample</title></head><table>' +
    rows.map(r => '<tr>' + r.map(c => '<td><b>' + c.replaceAll(' ', '&nbsp;') + '</b></td>').join('') + '</tr>').join('') +
    '</table></html>';
  const markdown = rows.map(row => row.map(c => '**' + c + '**').join(' | ')).join('  \n');
  return {from: {emailAddress:{address:'support@mudflapinc.com'}}, subject:'Your Mudflap receipt for ' + merchant,
    body:{contentType: format === 'html' || format === 'markdown' ? 'html' : 'text',
      content: format === 'html' ? html : format === 'markdown' ? markdown : text}};
}

function changeField(label, value) {
  return fields.map(r => r[0] === label ? [r[0],value] : r);
}

for (const format of ['html','text','markdown']) {
  test('reads final charged amount, original driver, truck, date and quantity from ' + format, () => {
    const result = parseMudflapReceipt(message(fields,format));
    assert.equal(result.purchaseDate, '2026-12-07');
    assert.equal(result.transactionId, 'T123456789');
    assert.equal(result.truckNumber, '0012');
    assert.equal(result.purchasedBy, 'Sample Driver');
    assert.equal(result.amountCents, 39550);
    assert.equal(result.gallons, 100.125);
    assert.deepEqual(result.products, [{name:'DIESEL #2 WINTERIZED', kind:'motor_fuel', gallons:100.125}]);
    assert.equal(result.location, merchant + ', 21 Sample Avenue, Test City, TX, 75000');
    assert.deepEqual(result.paymentMethod, {brand:'MASTERCARD',last4:'1234'});
  });
}

test('requires direct trusted sender, original subject, and consistent envelope identities', () => {
  const m = message();
  assert.equal(isMudflapReceipt({...m, sender:m.from, from:undefined}), true);
  assert.equal(isMudflapReceipt({...m, subject:'Fwd: ' + m.subject}), false);
  assert.equal(isMudflapReceipt({...m, from:{emailAddress:{address:'billing@example.org'}}}), false);
  assert.equal(isMudflapReceipt({...m, sender:{emailAddress:{address:'billing@example.org'}}}), false);
});

test('conflicting fields and adjustments are reviewable without relying on unrelated totals', () => {
  for (const [m, reason] of [
    [message(fields.filter(r => r[0] !== 'TOTAL CHARGED')), 'total_charged'],
    [message([...fields, ['TOTAL CHARGED','$400.00']]), 'total_charged'],
    [message([...fields, ['PURCHASED BY','Other Driver']]), 'purchased_by'],
    [message(changeField('PURCHASE DATE','Fri, February 30, 2026')), 'purchase_date'],
    [message(changeField('Truck #:', '')), 'truck_number'],
    [message(changeField('TOTAL CHARGED','$39,5.50')), 'total_charged'],
    [message([...fields, ['Refunded']]), 'receipt_correction_or_hold'],
    [message(changeField('TRANSACTION ID','0000')), 'transaction_id'],
    [{...message(), subject:'Your Mudflap receipt for Another stop'}, 'fuel_stop'],
  ]) assert.throws(() => parseMudflapReceipt(m), new RegExp('^Error: ' + reason + '$'));
});

test('records separate product quantities and full charge on mixed diesel, reefer and DEF purchases', () => {
  const rows = fields.flatMap(r => r[0] === 'TOTAL' ? [r, ['REEFER DIESEL'], ['GALLONS','6.456'], ['BULK DEF'], ['GALLONS','3.111']] : [r]);
  const r = parseMudflapReceipt(message(rows));
  assert.equal(r.amountCents,39550);
  assert.equal(r.gallons,106.581);
  assert.equal(r.defGallons,3.111);
  assert.deepEqual(r.products.map(p=>p.kind),['motor_fuel','reefer','def']);
});

test('keeps unverified payment details out of the result', () => {
  const missing = parseMudflapReceipt(message(fields.filter(r => r[0] !== 'PAYMENT METHOD')));
  assert.equal(missing.paymentMethod,null);
  const unmasked = parseMudflapReceipt(message(changeField('PAYMENT METHOD','VISA 4000 0000 0000 0001')));
  assert.equal(unmasked.paymentMethod,null);
});

test('handles explicit discounts and comma separators in the final charge', () => {
  const r = parseMudflapReceipt(message(changeField('TOTAL CHARGED','$1,039.50')));
  assert.equal(r.amountCents,103950);
});
