import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCompanyRatePages} from '../../app/operator/companyRateReader.js';
import {bestBayRate,bestBayLogoOnly} from '../../app/operator/bestBayRate.js';
import {rateLayoutIndex,learnRateRules,applyRateRules} from '../../app/operator/rateLayoutMemory.js';
function sample(n=1){
 const rows=['Page 1','Shipment ID','Rate Confirmation','Jun 1, 2027','12345-0000'+n,
 'P: (312) 555-0100 | F: | E: ops'+n+'@bestbaylogistics.com','Route','Pickup','Mill '+n,'Jun 1, 2027','123 Main St Detroit, MI 48201','13:00 Apt','No Touch PU: P'+n+' // Take trailer photos','Delivery','Depot '+n,'Jun 2, 2027','456 Market St Albany, NY 12207','20:00 Apt','No TouchDO: D'+n+' // DEL APPT CONFIRMED','Items','Salt','Equipment','Truck, van','53 ft • 30,000.00 lbs','Carrier','Test carrier','Rate','Freight - flat','$2,00'+n+'.00','Total','$2,00'+n+'.00','TERMS AND CONDITIONS','Best Bay Logistics, Inc.'];
 return [{number:1,observations:[{source:'pdf-text-layer',sourceImageId:'sample',lines:rows.map(text=>({text,confidence:1}))}]}];
}
test('Best Bay separates freight and reference numbers and converts summer local appointments',()=>{
 const r=parseCompanyRatePages(sample());
 assert.equal(r.broker,'Best Bay Logistics, Inc.'); assert.equal(r.gross,'2001.00');
 assert.equal(r.pickupAt,'2027-06-01T17:00:00.000Z');assert.equal(r.deliveryAt,'2027-06-03T00:00:00.000Z');
 assert.equal(r.pu,'P1');assert.equal(r.del,'D1');assert.match(r.steps,/30,000/);
});
test('same format, different document reads only current values',async()=>{
 const a=await rateLayoutIndex(sample()),b=await rateLayoutIndex(sample(2));
 assert.equal(a.key,b.key);
 const patch=applyRateRules(b,learnRateRules(a,bestBayRate(sample())),{});
 assert.equal(patch.gross,'2002.00');assert.equal(patch.loadNumber,'12345-00002');
 assert.equal(patch.brokerEmail,'ops2@bestbaylogistics.com');assert.equal(patch.del,'D2');
});
test('ambiguous totals, extra stops, mixed shipments and unknown time zones require review',()=>{
 for(const value of ['Delivery','Total']){
 const p=sample();p[0].observations[0].lines.push({text:value});assert.equal(bestBayRate(p),null);}
 assert.equal(bestBayRate([...sample(),...sample(2)]).invalidDocument,true);
 const p=sample();p[0].observations[0].lines[10].text='123 Main St Test, FL 32301';
 assert.equal(bestBayRate(p).pickupAt,undefined);
});
test('only the isolated Best Bay logo is exempt from extra image review',()=>{
 const lines=[{text:'Rate Confirmation',box:{y:.02,height:.01}},{text:'125 S. Wacker Drive, Suite 1250, Chicago',box:{y:.14}}, {text:'E: ops@bestbaylogistics.com'}];
 const coverage={nativeQuality:'usable',rasterInspection:'inspected',imageCount:1,rasterRegions:[{x:.353,y:.074,width:.294,height:.059}]};
 assert.equal(bestBayLogoOnly(lines,coverage),true);
 assert.equal(bestBayLogoOnly(lines,{...coverage,imageCount:2}),false);
 coverage.rasterRegions[0].y=.42;
 assert.equal(bestBayLogoOnly(lines,coverage),false);
});
