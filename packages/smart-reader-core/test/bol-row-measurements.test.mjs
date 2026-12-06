import assert from 'node:assert/strict';
import test from 'node:test';
import {readDocument,resolveEvidence,textObservation} from '../src/index.js';
import {fieldsForProfile} from '../src/engine.js';
import {createAnalysisProjection} from '../src/analysisProjection.js';
import {scanWithSourceFields} from '../src/scanFields.js';

const cell=(text,x,y,width=.04,confidence=.96)=>({text,box:{x,y,width,height:.009},confidence});
const scan=(id='first')=>({id,sourceImageId:'image-'+id,lines:[
  cell('BILL OF LADING',.1,.05,.3),cell('BOL: B1234',.1,.10,.2),
  cell('SHIPPER: Example Plant',.1,.15,.3),cell('CONSIGNEE: Sample Store',.1,.20,.3),
  cell('Qty Type Weight',.06,.45,.15),cell('Dimensions',.6,.45,.1),
  cell('4',.07,.47),cell('Box 1,101 LB',.12,.47,.1),cell('44 X 32 X 88',.6,.47,.1),
  cell('895.0 X 33 X 40',.6,.487,.1),cell('3400 LBS',.17,.489,.07),cell('Box',.12,.49),cell('8',.07,.49),
  cell('Weight of entire shipment, subject to limits',.06,.86,.45),
]});
const read=(...observations)=>readDocument({documentId:'synthetic-row-table',pages:[{observations}]});
const values=fields=>[fields.weight.value,fields.totalUnits.value];
const table=(...rows)=>textObservation(['BILL OF LADING','BOL: B1234','SHIPPER: Example Plant',
  'CONSIGNEE: Sample Store','QTY TYPE WEIGHT',...rows].join('\n'));

test('BOL and POD derive page row sums from merged and split cells with exact evidence',()=>{
  const input=scan(),before=structuredClone(input),result=read(input);
  assert.deepEqual(input,before);
  for(const kind of ['bol','pod']){
    const fields=fieldsForProfile(result.pages,kind);
    assert.deepEqual(values(fields),['4501 LB','12']);
    assert.deepEqual(fields.totalUnits.calculation,{method:'sum_item_rows',unit:'boxes',terms:[4,8]});
    assert.deepEqual(fields.weight.calculation.terms,[1101,3400]);
    for(const key of ['weight','totalUnits']){
      const field=fields[key],candidate=field.candidates[0];
      assert.equal(field.status,'supported');
      assert.match(field.label,/calculated/);
      assert.equal(candidate.rawValue,null);
      assert.deepEqual(candidate.evidence.map(e=>e.quote),key==='weight'?['1,101 LB','3400 LBS']:['4','8']);
      for(const e of [...candidate.evidence,...candidate.labelEvidence])assert.ok(resolveEvidence(result,e));
    }
  }
  const analysis={},review={analysis,result};
  const saved=createAnalysisProjection({analysis,review});
  assert.deepEqual(values(saved.groups[0].fields),['4501 LB','12']);
  assert.equal(saved.groups[0].fields.weight.candidates[0].evidence[0].supportMethod,'sum_item_rows');
  assert.equal(saved.autoFile,false);
  const {fields}=scanWithSourceFields(analysis,review,'bol');
  assert.equal(fields.weight,'4501 LB');
  assert.equal(fields.totalUnits,'12');
});

test('duplicate OCR passes are independent, conflicting item rows do not produce a total',()=>{
  const second=scan('second');
  assert.deepEqual(values(read(scan(),second).documents[0].fields),['4501 LB','12']);
  second.lines.find(l=>l.text==='8').text='9';
  assert.deepEqual(values(read(scan(),second).documents[0].fields),[null,null]);
});

test('printed totals retain precedence and decimal kilogram weights are summed exactly',()=>{
  const rows=['2 Cases 1.101 KG','3 Case 0.2 KGS'];
  assert.deepEqual(values(read(table(...rows)).documents[0].fields),['1.301 KG','5']);
  const fields=read(table(...rows,'Total Weight: 7 KG','Total Units: 10')).documents[0].fields;
  assert.deepEqual(values(fields),['7 KG','10']);
  assert.equal(fields.weight.calculation,undefined);
});

test('incomplete, heterogeneous or ambiguous rows cannot create unsupported sums',()=>{
  for(const row of ['3 Box 750','3 Box 1 KG','3 Case 10 LB','3 Box 4.5 LB EACH','3 Box 2,3 LB','3 Box 10 LB 45','0 Box 20 LB']){
    const fields=read(table('2 Box 310 LB','5 Box 450 LB',row)).documents[0].fields;
    assert.deepEqual(values(fields),[null,null],row);
  }
  const input=scan();
  input.lines.find(l=>l.text==='8').confidence=.22;
  assert.deepEqual(values(read(input).documents[0].fields),[null,null]);
  const {pages}=read(scan());
  assert.deepEqual(values(fieldsForProfile([...pages,{...pages[0],id:'p2',number:2}],'pod')),[null,null]);
});

test('an OCR-clipped Qty needs three aligned columns and strictly positive row quantities',()=>{
  const clipped=(id,first)=>({id,sourceImageId:id,lines:[
    ...scan().lines.slice(0,4),
    cell('Qy',.06,.45,.02,.71),cell('Type',.12,.45),cell('Weight',.17,.45),
    cell(first,.065,.47),cell('Box',.12,.47),cell('1,101 LB',.17,.47),
    cell('8',.065,.49),cell('Box',.12,.49),cell('3400 LBS',.17,.49),
  ]});
  const good=clipped('aligned','4'),bad=clipped('zero','0');
  assert.deepEqual(values(read(good,bad).documents[0].fields),['4501 LB','12']);
  assert.deepEqual(values(read(bad).documents[0].fields),[null,null]);
  good.lines.at(-2).box.x=.145;
  assert.deepEqual(values(read(good).documents[0].fields),[null,null]);
  const plain=table('2 Box 100 LB','3 Box 200 LB');
  plain.lines.find(l=>l.text==='QTY TYPE WEIGHT').text='Qy Type Weight';
  assert.deepEqual(values(read(plain).documents[0].fields),[null,null]);
});

test('weak table headers need an intact heading and identical rows across distinct source images',()=>{
  const first=scan(),second=scan('separate');
  first.lines[4].confidence=.51;
  second.lines.splice(4,1,cell('Qy',.06,.45,.018,.82),cell('Type Weight',.12,.45,.09,.63));
  second.lines.splice(second.lines.findIndex(l=>l.text==='Box 1,101 LB'),1,cell('Box',.12,.47),cell('1,101 LB',.17,.47));
  assert.deepEqual(values(read(first).documents[0].fields),[null,null]);
  assert.deepEqual(values(read(second).documents[0].fields),[null,null]);
  assert.deepEqual(values(read(first,second).documents[0].fields),['4501 LB','12']);
  const copy={...second,sourceImageId:first.sourceImageId};
  assert.deepEqual(values(read(first,copy).documents[0].fields),[null,null]);
  second.lines.find(l=>l.text==='8').text='7';
  assert.deepEqual(values(read(first,second).documents[0].fields),[null,null]);
});
