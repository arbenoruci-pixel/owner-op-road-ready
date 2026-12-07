import test from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildRelayPdf,buildRecoveryPdf} from '../../lib/rr-lease/relay-pdf.js';
import {relayDraftBreakdown} from '../../app/operator/relayDraftBreakdown.js';

const sample = {
  invoiceId:'AZNG'+'12345678'.repeat(4),carrier:'Example Freight LLC',
  periodStart:'2026-01-04',periodEnd:'2026-01-10',driverName:'Example Driver',companyName:'Example Trucking',
  payDate:'2026-01-15',grossCents:100000,baseCents:80650,fuelCents:1850,tonuCents:17500,otherCents:0,
  completedCount:3,tripCount:1,singleCount:1,tonuCount:1,feeBps:800,feeCents:8000,insuranceCents:30000,
  eldCents:0,recoveryCents:62000,recoveryOpeningCents:72001,recoveryRemainingCents:10001,netCents:0,
  recoveryInvoiceId:'PRIOR-REF',recoveryAuthorizedBy:'Example Manager',recoveryAuthorizedOn:'2026-01-02',
  recoveryPeriodStart:'2025-12-21',recoveryPeriodEnd:'2025-12-27',
  recoveryHistory:[{invoiceId:'PREVIOUS-WEEK',periodStart:'2025-12-28',periodEnd:'2026-01-03',recoveryCents:805}],
  items:[
    {type:'trip',id:'T-EXAMPLE',date:'2026-01-04',grossCents:40000,loads:[
      {id:'LEG-ONE',route:'AAA1->BBB2',date:'2026-01-04',grossCents:850},
      {id:'LEG-TWO',route:'BBB2->AAA1',date:'2026-01-04',grossCents:1000}]},
    {type:'single',date:'2026-01-07',route:'AAA1->CCC3',id:'SOLO-REF',grossCents:42500,loads:[]},
    {type:'tonu',date:'2026-01-08',id:'CANCELLED-REF',grossCents:17500,loads:[]},
  ],
};

async function inspect(bytes) {
  assert.ok(bytes instanceof Uint8Array);
  const task = getDocument({data:new Uint8Array(bytes),useSystemFonts:true,isEvalSupported:false});
  try {
    const pdf = await task.promise, pages = [];
    for (let i=1;i<=pdf.numPages;i++) {
      const page = await pdf.getPage(i);
      const {items} = await page.getTextContent();
      for (const {str,width,transform} of items) {
        if (!str?.trim()) continue;
        assert.ok(transform[4] >= 37 && transform[4]+width <= 575,[str,transform[4],width,transform[4]+width].join(" "));
        assert.ok(transform[5] >= 21 && transform[5] <= 755,str);
      }
      pages.push(items);
    }
    return {pages,text:pages.flat().map(i => i.str).join(' '),attachments:await pdf.getAttachments()};
  } finally {
    await task.destroy();
  }
}

test('draft lists child pay, standalone and TONU once and reconciles in the driver wallet',async () => {
  const {pages,text,attachments} = await inspect(await buildRelayPdf(sample));
  assert.equal(pages.length,1);
  assert.deepEqual(relayDraftBreakdown(pages[0],sample),
    {gross:100000,fee:-8000,feeLabel:'Narta fee (8%)',insurance:-30000,eld:0,recovery:-62000,net:0});
  for (const id of ['T-EXAMPLE','LEG-ONE','LEG-TWO','SOLO-REF','CANCELLED-REF','PRIOR-REF'])
    assert.equal(text.split(id).length,2);
  assert.match(text,/AAA1->BBB2\s+\$8.50/);
  assert.match(text,/Remaining balance\s+\$100.01/);
  assert.doesNotMatch(text,/\b(?:paid|sent)\b/i);
  assert.equal(attachments,null);
});

test('ordinary draft keeps the existing four-row breakdown and has no recovery ledger',async () => {
  const model = {...sample,recoveryCents:0,recoveryRemainingCents:0,netCents:62000};
  const {pages,text} = await inspect(await buildRelayPdf(model));
  assert.deepEqual(relayDraftBreakdown(pages[0],model),
    {gross:100000,fee:-8000,feeLabel:'Narta fee (8%)',insurance:-30000,eld:0,net:62000});
  assert.doesNotMatch(text,/recovery|remaining balance|PRIOR-REF/i);
});

test('source report embeds exact workbook bytes and omits private settlement deductions',async () => {
  const bytes = Uint8Array.of(80,75,3,4,97,98,99);
  const {attachments,text} = await inspect(await buildRelayPdf(sample,bytes));
  assert.deepEqual(Object.keys(attachments),[sample.invoiceId+'.xlsx']);
  assert.deepEqual(attachments[sample.invoiceId+'.xlsx'].content,bytes);
  assert.doesNotMatch(text,/Narta fee|recovery|insurance|Net payable|PRIOR-REF/i);
  assert.match(text,/Invoice total\s+\$1,000.00/);
});

test('recovery record ties the remaining balance to original authorization and current draft',async () => {
  const {text} = await inspect(await buildRecoveryPdf(sample));
  for (const part of ['PRIOR-REF','PREVIOUS-WEEK',sample.invoiceId,'Jan 2, 2026','Dec 21, 2025','Jan 10, 2026',
    'Example Manager','$720.01','-$620.00','$100.01','-$8.05','unverified','returned or voided']) assert.ok(text.includes(part),part);
  const closed = {...sample,recoveryOpeningCents:62000,recoveryRemainingCents:0};
  assert.match((await inspect(await buildRecoveryPdf(closed))).text,/No further deduction/);
});

test('pagination preserves all child identifiers and shows the single invoice total only at the end',async () => {
  const loads = Array.from({length:100},(_,i) => ({...sample.items[0].loads[0],id:'TEST-'+String(i).padStart(3,'0')}));
  const {pages,text} = await inspect(await buildRelayPdf({...sample,items:[{...sample.items[0],loads}]}));
  assert.ok(pages.length >= 3);
  for (const {id} of loads) assert.equal(text.split(id).length,2);
  assert.equal(text.split('Invoice total').length,2);
  assert.ok(pages.at(-1).some(item => item.str === 'Invoice total'));
  assert.ok(relayDraftBreakdown(pages[0],sample));
});
