import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence,textObservation} from '../src/index.js';
import {describeReaderDocument} from '../src/documentDescription.js';
import {savedReadingReview,filingTypeForReview} from '../src/recovery.js';
import {createAnalysisProjection} from '../src/analysisProjection.js';

const page = (...observations) => ({observations});
const fromText = (text, source='pdf-text-layer') => page(textObservation(text,{source}));
const read = (...pages) => readDocument({documentId:'lease_with_amount_invoice.pdf',pages});
function layout(phrases) {
  return {id:'layout',source:'existing-phone-ocr',sourceImageId:'capture-1',lines:phrases.map(([text,y,height],i) => ({
    id:'l'+i,text,box:{x:.08,y,width:.8,height},confidence:.96
  }))};
}

test('unfamiliar printed titles and marked issuers survive with exact source proof', () => {
  for (const title of ['Office Space Lease','Regional Travel Itinerary','Insurance Renewal Notice','Equipment Lease Agreement']) {
    const result = read(fromText('  '+title+'  \n Issued by: North County Bureau \nWe will update your file after the appointment.'));
    const [group] = result.documents;
    const description = group.description;
    assert.equal(group.kind,'unknown');assert.deepEqual(group.fields,{});assert.equal(group.canAutoFile,false);
    assert.equal(description.title,title);assert.equal(description.issuer,'North County Bureau');
    assert.equal(description.legibility,'readable');
    for (const [value,evidence] of [['title','titleEvidence'],['issuer','issuerEvidence'],['excerpt','excerptEvidence']]) {
      assert.equal(description[value],description[evidence].quote);
      assert.equal(resolveEvidence(result,description[evidence]).page.number,1);
    }
    const saved = savedReadingReview(result),analysis = {};
    assert.equal(filingTypeForReview(saved),null);
    assert.deepEqual(saved.documents[0].description,description);
    assert.deepEqual(createAnalysisProjection({analysis,review:{analysis,result}}).groups[0].description,description);
  }
});

test('an arbitrary visible OCR heading gains its name from its actual layout', () => {
  const result = read(page(layout([['Almanach des abeilles',.08,.055],['Les jardins ouvriront demain.',.27,.021],['Entrée libre le dimanche.',.31,.021]])));
  const d = result.documents[0].description;
  assert.equal(d.title,'Almanach des abeilles');assert.equal(d.titleEvidence.sourceImageId,'capture-1');
  assert.equal(d.titleEvidence.box.y,.08);assert.equal(d.issuer,null);assert.equal(d.legibility,'readable');
});

test('a printed subject can name an unrelated letter; body mentions and filenames cannot', () => {
  const subject = 'Annual Wildflower Walk';
  const result = read(fromText('Subject: '+subject+'\nPlease bring the invoice for the previous meeting.'));
  assert.equal(result.documents[0].description.title,subject);assert.equal(result.documents[0].kind,'unknown');
  const prose = read(fromText('The agreement expires next week.\nPlease bring a copy of your invoice to our next meeting.'));
  assert.equal(prose.documents[0].description.title,null);
  assert.equal(prose.documents[0].description.legibility,'readable');assert.match(prose.documents[0].description.excerpt,/agreement/);
});

test('empty, garbled, weak OCR, barcode and cropped-only reads stay unnamed and unreadable', () => {
  const weak = layout([['Flight Itinerary',.08,.055],['All ticket holders meet outside.',.3,.021]]);
  for (const line of weak.lines) line.confidence = .31;
  for (const observation of [textObservation(''), textObservation('888 777 ///////\n ZZZZ QQQQ XXYY'),weak,
    textObservation('Commercial Office Lease',{source:'barcode-code128'}),textObservation('Flight Itinerary',{id:'1-party-detail-1'})]) {
    const d = read(page(observation)).documents[0].description;
    assert.equal(d.legibility,'unreadable');assert.equal(d.title,null);assert.equal(d.issuer,null);assert.equal(d.excerpt,null);
  }
});

test('source disagreements keep the name pending and document scopes stay independent', () => {
  const result = read(page(textObservation('Travel Itinerary',{id:'a'}),textObservation('Office Lease',{id:'b'})),fromText('Title: Another File'));
  const d = describeReaderDocument([result.pages[0]]);
  assert.equal(d.title,null);assert.equal(d.legibility,'readable');
  assert.equal(describeReaderDocument([result.pages[1]]).titleEvidence.pageNumber,2);
  assert.notEqual(d.title,'Another File');
});

test('saving ignores ungrounded caller edits to a printed title', () => {
  const result = read(fromText('Title: Annual Meeting\nLocation: Central Hall'));
  result.documents[0].description.title='Fleet expense';
  assert.equal(savedReadingReview(result).documents[0].description.title,'Annual Meeting');
});

test('generic equipment lease needs independent vehicle evidence and separate dated roles', () => {
  const body = 'Lessor: Elm Rentals\nLessee: Oak Transit\nUnit # T-20\nIssue date: 2026-02-08';
  for (const asset of ['Equipment: Hydraulic dock leveler','Premises: Suite 41','']) {
    const group = read(fromText('Equipment Lease Agreement\n'+body+'\n'+asset)).documents[0];
    assert.equal(group.kind,'unknown');assert.equal(group.description.title,'Equipment Lease Agreement');
  }
  for(const [heading,asset] of [['Tractor Lease Agreement',''],['Trailer Lease Agreement',''],['Equipment Lease Agreement','Equipment: Dry van trailer'],['Lease Agreement','VIN: 1XKYD49X8NJ123456']]) {
    const text=heading+'\n'+body+'\n'+asset;
    const group = read(fromText(text)).documents[0];assert.equal(group.kind,'lease_agreement');
    assert.equal(group.fields.issueDate.value,'2026-02-08');assert.equal(group.fields.effectiveDate.value,null);
    assert.equal(read(fromText(text+'\nEffective date: 2026-04-19')).documents[0].fields.effectiveDate.value,'2026-04-19');
  }
});

test('only the printed issue or document date is shown and an identifier row never names the source', () => {
  const group = read(fromText('Agreement No. MZ-84824\nEquipment Lease Agreement\nDate issued: 11/24/2026\nDue date: 2026-12-06')).documents[0];
  assert.equal(group.description.title,'Equipment Lease Agreement');assert.equal(group.description.date,'11/24/2026');
  assert.equal(group.description.dateEvidence.quote,group.description.date);assert.equal(group.description.dateEvidence.pageNumber,1);
  for (const line of ['Date: 02/03/2026','Issue date: 2026-13-34','Date: 12/31/26','Effective: December 4, 2026','Due date: December 4, 2026','Date: February 4, 2026\nDate: March 4, 2026']) {
    assert.equal(read(fromText('Office Lease\n'+line)).documents[0].description.date,null);
  }
  assert.equal(read(fromText('Office Lease\nDate: December 4, 2026')).documents[0].description.date,'December 4, 2026');
});
