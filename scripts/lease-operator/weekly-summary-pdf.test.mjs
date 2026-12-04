import test from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildWeeklySummaryPdf} from '../../app/operator/weeklySummaryPdf.js';

test('weekly PDF keeps the displayed amount, pending deductions and original status across pages', async () => {
  const bytes = await buildWeeklySummaryPdf({
    title:'Driver settlement', operatorName:'Test Driver', week:'Nov 23–29, 2026',
    status:'Draft', amountLabel:'Estimated payout', amount:'$1,234.50',
    rows:[['Carrier fee','−$200.00'],['Insurance','Pending review'],
      ...Array.from({length:80}, (_, n) => ['Test load ' + (n + 1), '$100.00'])],
  });
  const task = getDocument({data:bytes,useSystemFonts:true,isEvalSupported:false});
  try {
    const doc = await task.promise;
    assert.ok(doc.numPages > 1);
    const pages = [];
    for (let n=1; n<=doc.numPages; n++) {
      const page=await doc.getPage(n);
      pages.push((await page.getTextContent()).items.map(item=>item.str).join(' '));
    }
    const text=pages.join(' ').replace(/\s+/g,' ');
    for (const value of ['Test Driver','Draft','Estimated payout','$1,234.50','Carrier fee -$200.00','Insurance Pending review','Test load 80']) {
      assert.ok(text.includes(value),value);
    }
    assert.doesNotMatch(text,/Paid/);
  } finally { await task.destroy(); }
});
