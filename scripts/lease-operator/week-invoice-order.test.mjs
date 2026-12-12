import test from 'node:test';
import assert from 'node:assert/strict';
import {newestInvoiceFirst} from '../../app/operator/invoiceSort.js';
import {chicagoDay,currentWeek,weekStart,moveDay} from '../../app/operator/financials.js';

test('invoices show latest change first, independent of UUID order',()=>{
  const rows=[
    {load_id:'z',load_number:'300',updated_at:'2026-12-09T08:00:00Z'},
    {load_id:'a',load_number:'400',updated_at:'2026-12-12T07:00:00Z'},
    {load_id:'b',load_number:'200',updated_at:'2026-12-11T23:59:59Z'},
  ];
  const before=rows.map(r=>r.load_id);
  assert.deepEqual(newestInvoiceFirst(rows).map(r=>r.load_number),['400','200','300']);
  assert.deepEqual(rows.map(r=>r.load_id),before,'Never mutate server cursor order');
  assert.deepEqual(newestInvoiceFirst([]),[]);
});

test('missing timestamps sort safely with deterministic ties',()=>{
  const rows=[{load_number:'A',load_id:'a'}, {load_number:'B',load_id:'b'},
    {load_number:'C',load_id:'c',updated_at:'invalid date'}];
  assert.deepEqual(newestInvoiceFirst(rows).map(x=>x.load_number),['C','B','A']);
});

test('Chicago settlement period uses a half-open Monday midnight to Monday midnight range',()=>{
  assert.equal(weekStart('2026-12-07'),'2026-12-07');
  assert.equal(weekStart('2026-12-13'),'2026-12-07');
  assert.equal(weekStart('2026-12-14'),'2026-12-14');
  assert.equal(moveDay('2026-12-07',7),'2026-12-14');
  assert.equal(chicagoDay(new Date('2026-12-14T05:59:59Z')),'2026-12-13');
  assert.equal(chicagoDay(new Date('2026-12-14T06:00:00Z')),'2026-12-14');
  assert.equal(currentWeek(new Date('2026-12-14T05:59:59Z')),'2026-12-07');
  assert.equal(currentWeek(new Date('2026-12-14T06:00:00Z')),'2026-12-14');
});
