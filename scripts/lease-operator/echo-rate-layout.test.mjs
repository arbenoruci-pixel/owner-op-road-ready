import assert from 'node:assert/strict';
import test from 'node:test';
import {parseEchoRate,echoLogoOnly} from '../../app/operator/echoRateLayout.js';
import {cell,echoRatePages as fixture} from './echo-rate-fixture.mjs';
const row=(pages,page,prefix)=>pages[page-1].observations[0].lines.find(l=>l.text.startsWith(prefix));
const add=(pages,page,text,x=.04,y=.10)=>pages[page-1].observations[0].lines.push(cell(text,x,y));

test('each Echo confirmation supplies its own load, total, stops and references',()=>{
  for(const [n,m,p,d] of [['88440012','3,125.75','PX-123','DL-456'],['98992334','1,100.00','PX-789','DL-100']]){
    const x=parseEchoRate(fixture(n,m,p,d));
    assert.equal(x.loadNumber,n);assert.equal(x.gross,m.replace(',',''));assert.equal(x.pu,p);assert.equal(x.del,d);
    assert.equal(x.pickup,'123 Test Ave, ALBANY, NY 12201');
    assert.equal(x.delivery,'456 Test Blvd, INDIANAPOLIS, IN 46201');
    assert.equal(x.pickupWindow,'01/05/2027 13:00 – 01/05/2027 15:00');
    assert.equal(x.pickupAt,'');assert.equal(x.pickupTz,'America/New_York');
    assert.equal(x.deliveryAt,'2027-01-06T21:30:00Z');
    assert.equal(x.brokerEmail,'dispatch@echo.com');assert.match(x.steps,/\$500 late fee/);
    assert.equal(x.extraStops.length,0);assert.deepEqual(x.warnings,[]);
  }
});

test('multiple printed references stay together',()=>{
  const x=parseEchoRate(fixture('88440012','3,125.75','PX-123, 456/789','DL-456, 222/333'));
  assert.equal(x.pu,'PX-123, 456/789');assert.equal(x.del,'DL-456, 222/333');
});

test('a printed range stays a range, and a single local appointment maps to its instant',()=>{
  const p=fixture();row(p,2,'Latest:').text='Latest: 01/05/2027 13:00';
  const x=parseEchoRate(p);assert.equal(x.pickupAt,'2027-01-05T18:00:00Z');assert.equal(x.pickupWindow,'01/05/2027 13:00');
});

test('reversed or impossible windows remain reviewable without appointment suggestions',()=>{
  for(const [early,late] of [['01/05/2027 15:00','01/05/2027 13:00'],['02/30/2027 13:00','02/30/2027 13:00']]){
    const p=fixture();row(p,2,'Earliest:').text='Earliest: '+early;row(p,2,'Latest:').text='Latest: '+late;
    const x=parseEchoRate(p);assert.equal(x.pickupAt,'');assert.match(x.warnings.join(' '),/Verify local pickup/);
    assert.match(x.pickupWindow,new RegExp(early.replaceAll('/','\\/')));
  }
});

test('ambiguous and nonexistent local clocks never select a UTC instant',()=>{
  for(const printed of ['11/07/2027 01:30','03/14/2027 02:30']){
    const p=fixture();row(p,2,'Earliest:').text='Earliest: '+printed;row(p,2,'Latest:').text='Latest: '+printed;
    const x=parseEchoRate(p);assert.equal(x.pickupAt,'');assert.match(x.warnings.join(' '),/Verify local pickup/);
  }
});

test('a state spanning zones does not imply a single time zone',()=>{
  const p=fixture();row(p,2,'INDIANAPOLIS').text='WEST WENDOVER NV 89883';
  const x=parseEchoRate(p);assert.equal(x.deliveryAt,'');assert.equal(x.deliveryTz,'');
  assert.match(x.deliveryWindow,/16:30/);assert.match(x.warnings.join(' '),/Verify local delivery/);
});

test('conflicting ORDER, support and service identifiers reject mixed loads',()=>{
  for(const change of [p=>add(p,2,'ORDER 12345678'),p=>{row(p,1,'Service for Load').text='Service for Load # 12345678';},
    p=>{row(p,1,'Call the Driver').text='Call the Driver Support line and ask for Load Number 12345678';}]){
    const p=fixture();change(p);assert.equal(parseEchoRate(p).invalidDocument,true);
  }
});

test('a conflicting high confidence scan cannot silently override a native identity',()=>{
  const p=fixture();p[1].observations.push({source:'existing-phone-ocr',lines:[{...cell('ORDER 12345678',.4,.1),confidence:.98}]});
  assert.equal(parseEchoRate(p).invalidDocument,true);
  p[1].observations[1].lines[0].confidence=.4;assert.equal(parseEchoRate(p).loadNumber,'88440012');
});

test('conflicting, malformed or foreign totals stay blank',()=>{
  for(const change of [p=>{p[0].observations[0].lines.at(-1).text='$9,999.99';},
    p=>{p[0].observations[0].lines.at(-1).text='$3,12.75';},p=>add(p,1,'CAD'),
    p=>{p[0].observations[0].lines.at(-1).text='unreadable';}]){
    const p=fixture();change(p);const x=parseEchoRate(p);assert.equal(x.gross,'');assert.equal(x.uncertainTotal,true);
  }
});

test('billing instructions and incidental insurance or fee amounts never become agreed pay',()=>{
  const p=fixture();add(p,2,'Insurance $1,000,000.00');add(p,2,'InstaPay Payment - 2.0% Fee');
  const x=parseEchoRate(p);assert.equal(x.gross,'3125.75');
  for(const key of ['detention','layover','lumper','podDeadline'])assert.equal(x[key],'');
  assert.match(x.steps,/ALL ACCESSORIAL CHARGES MUST BE PRE-APPROVED/);
  assert.match(x.steps,/SIGNED BOL \/ SIGNED DELIVERY RECEIPT/);
});

test('unrelated branding, duplicate confirmations and mixed document packets are rejected',()=>{
  const unrelated=fixture();unrelated[0].observations[0].lines=unrelated[0].observations[0].lines.filter(l=>!l.text.includes('between Echo Global Logistics'));
  assert.equal(parseEchoRate(unrelated),null);
  const duplicate=fixture();duplicate.push({...duplicate[0],number:3});assert.equal(parseEchoRate(duplicate).invalidDocument,true);
  for(const title of ['INVOICE #123','BILL OF LADING','PROOF OF DELIVERY','TQL RATE CONFIRMATION FOR PO# 5555555']){
    const p=fixture();add(p,2,title);assert.equal(parseEchoRate(p).invalidDocument,true);
  }
});

test('missing routes are warned instead of manufacturing addresses',()=>{
  const p=fixture();row(p,2,'ALBANY').text='Unreadable';const x=parseEchoRate(p);
  assert.equal(x.pickup,undefined);assert.equal(x.delivery,undefined);assert.match(x.warnings.join(' '),/Review all Echo stops/);
  assert.equal(parseEchoRate(p.map(page=>({...page,observations:[]}))),null);
});

test('wrapped facility and suite stay in their stop column',()=>{
  const p=fixture();row(p,2,'Example Medical Co').text='Example Medical';row(p,2,'123 Test Ave').box.y=.391;
  row(p,2,'ALBANY').box.y=.423;add(p,2,'Company',.04,.38);add(p,2,'Suite 101',.04,.407);
  const x=parseEchoRate(p);assert.equal(x.pickupPlace,'Example Medical Company');assert.equal(x.pickup,'123 Test Ave, Suite 101, ALBANY, NY 12201');
});

test('stop instructions, freight counts, wrapped equipment and seal clauses survive reading',()=>{
  const p=fixture();add(p,2,'Check in at gate 4',.04,.501);add(p,2,'Use south dock',.04,.686);
  add(p,2,'Case: 30',.04,.442);
  row(p,1,'Note:').text='Note: Delivery Note: $500 late fee without notice. Physical license';
  add(p,1,'and DOT number required.',.04,.462);
  add(p,2,'Trailer seals must be applied, with the seal number noted on the bill of lading, prior to departure.',.087,.16);
  add(p,2,'Keep the seal intact until written approval from Echo management.',.087,.174);
  add(p,2,'Failure to deliver with the proper seal will result in a claim.',.087,.188);
  add(p,2,'To the extent the Service includes equipment, additional terms apply.',.087,.202);
  const x=parseEchoRate(p);assert.match(x.pickupInstructions,/Check in at gate 4/);assert.match(x.deliveryInstructions,/Use south dock/);
  assert.match(x.pickupInstructions,/Case: 30/);assert.match(x.steps,/Physical license and DOT number required/);
  assert.match(x.steps,/Keep the seal intact until written approval/);assert.match(x.steps,/Failure to deliver with the proper seal/);
  assert.doesNotMatch(x.steps,/To the extent the Service/);
});

test('continuation stops retain their printed order even if page observations arrive out of order',()=>{
  const p=fixture();const extra=p[1].observations[0].lines.filter(l=>l.box.y>=.518&&l.box.y<.70).map(l=>({...l,box:{...l.box}}));
  extra.find(l=>l.text==='456 Test Blvd').text='789 Last St';extra.find(l=>l.text.startsWith('DELV#')).text='DELV# LAST-7';
  p.push({number:3,observations:[{source:'pdf-text-layer',lines:extra}]});
  const x=parseEchoRate([p[2],p[0],p[1]]);assert.equal(x.extraStops.length,1);
  assert.equal(x.extraStops[0].address,'456 Test Blvd, INDIANAPOLIS, IN 46201');
  assert.equal(x.delivery,'789 Last St, INDIANAPOLIS, IN 46201');assert.equal(x.del,'LAST-7');
});

const headerCoverage=()=>({nativeQuality:'usable',rasterInspection:'inspected',imageCount:2,reasons:['possible-raster-fields'],rasterRegions:[
  {x:.686495,y:.045455,width:.239975,height:.114633},{x:.036765,y:.062932,width:.260912,height:.075096}]});
const footerCoverage=()=>({nativeQuality:'usable',rasterInspection:'inspected',imageCount:1,reasons:['possible-raster-fields'],rasterRegions:[
  {x:.372159,y:.827230,width:.238750,height:.037388}]});
function footer(){const p=fixture();add(p,2,'SUBMIT INVOICE TO:',.403,.808);add(p,2,'APTRUCKLOAD@ECHO.COM',.098,.843);add(p,2,'SIGNATURE:____________',.081,.944);return p[1].observations[0].lines;}

test('only the two observed header logos are exempt from OCR with complete native anchors',()=>{
  const lines=fixture()[0].observations[0].lines;
  assert.equal(echoLogoOnly(lines,headerCoverage()),true);
  for(const change of [c=>c.imageCount++,c=>c.rasterRegions[0].y+=.04,c=>c.rasterInspection='partial',c=>c.nativeQuality='weak']){
    const c=headerCoverage();change(c);assert.equal(echoLogoOnly(lines,c),false);
  }
  assert.equal(echoLogoOnly(lines.filter(l=>l.text!=='PAY SUMMARY'),headerCoverage()),false);
});

test('billing logo exemption accepts printed zero phone placeholders and rejects other damaged text',()=>{
  const lines=footer();assert.equal(echoLogoOnly(lines,footerCoverage()),true);
  const c=footerCoverage();c.nativeQuality='weak';c.reasons.push('repeated-native-glyphs');
  assert.equal(echoLogoOnly(lines,c),false);
  lines.push(cell('0000000000',.04,.423));assert.equal(echoLogoOnly(lines,c),true);
  lines.push(cell('AAAAAAAAAA',.04,.44));assert.equal(echoLogoOnly(lines,c),false);lines.pop();
  c.reasons.push('damaged-native-text');assert.equal(echoLogoOnly(lines,c),false);
  assert.equal(echoLogoOnly(lines.filter(l=>!l.text.startsWith('SIGNATURE')),footerCoverage()),false);
});
