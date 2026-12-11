import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {readCompanyRate} from '../../app/operator/companyRateReader.js';

async function syntheticRate({total='USD 3,125.60',extraPage=false}={}){
  const pdf=await PDFDocument.create({updateMetadata:false});
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  const addPage=()=>{const p=pdf.addPage();p.setSize(612,792);return p;};
  const page=addPage();
  const draw=(on,rows)=>{
    for(const [x,y,text] of rows)on.drawText(text,{font,size:10,x:x*612,y:(1-y)*792});
  };
  draw(page,[
    [.29,.07,'Carrier Rate Confirmation and Dispatch'],
    [.51,.10,'Lange Logistics Inc Chicago'],[.51,.12,'200 Sample Road'],
    [.51,.14,'Naperville, IL 60563'],[.51,.16,'Example Dispatcher'],
    [.51,.18,'test-dispatch@langelogistics.com'],[.51,.195,'(312) 555-0101 (phone)'],
    [.07,.22,'Load Number: 985432'],[.50,.22,'Carrier: EXAMPLE MOTOR CARRIER'],
    [.07,.24,'Rate: USD 3125.60 Fixed Cost'],[.07,.26,"Equipment Type: Reefer 53'"],
    [.50,.26,'Temp Control: Continuous (36F - 36F)'],
    [.075,.29,'Shipper Pickup - SAMPLE PICK'],
    [.08,.315,'Example Farm'],[.08,.332,'123 Sample Street'],
    [.08,.349,'Miami, FL US 33101'],[.42,.349,'Pickup/Delivery Number: SAMPLE PICK'],
    [.08,.365,'Expected Date: 02/02/2027'],[.08,.385,'Shipping/Receiving Hours: 06:00-08:00'],
    [.08,.405,'Appointment Required: No'],[.57,.425,'21000 lbs'],[.69,.425,'Produce - 15 pallets'],
    [.075,.47,'Consignee Delivery (Stop 2) - on bol'],
    [.08,.49,'Example Cold Storage - Port Area'],[.08,.507,'456 Sample Avenue'],
    [.08,.524,'West Deptford, NJ US 08086'],
    [.42,.524,'Delivery Instructions: Keep seal intact until'],
    [.42,.537,'receiver check-in.'],[.42,.55,'Pickup/Delivery Number: on bol'],
    [.08,.54,'Expected Date: 02/04/2027'],[.08,.56,'Shipping/Receiving Hours: 07:00-10:00'],
    [.08,.58,'Appointment Required: No'],[.57,.62,'21000 lbs'],[.69,.62,'Produce - 15 pallets'],
    [.45,.66,'Carrier Fees'],[.07,.70,'Total Cost'],[.82,.70,total],
    [.07,.78,'Please send all invoices to training-ap@langelogistics.com'],
    [.07,.81,'$50 fee for not accepting tracking']
  ]);
  draw(addPage(),[[.08,.11,'By accepting this load, carrier agrees to:'],
    [.08,.16,'Maintain compliance and notify the broker if shipment conditions differ.']]);
  if(extraPage)draw(addPage(),[[.08,.11,'BILL OF LADING'],[.08,.15,'Load Number: 128414']]);
  return new File([await pdf.save()],'synthetic-lange.pdf',{type:'application/pdf'});
}

test('Company Control reads the Lange PDF with USD terms, physical addresses and local windows',async()=>{
  const read=await readCompanyRate(await syntheticRate());
  assert.equal(read.identifiedRate,true);
  assert.equal(read.invalidDocument,false);
  assert.equal(read.broker,'Lange Logistics');
  assert.equal(read.brokerEmail,'test-dispatch@langelogistics.com');
  assert.equal(read.loadNumber,'985432');
  assert.equal(read.gross,'3125.60');
  assert.equal(read.pickup,'123 Sample Street, Miami, FL 33101');
  assert.equal(read.delivery,'456 Sample Avenue, West Deptford, NJ 08086');
  assert.match(read.pickupWindow,/02\/02\/2027 06:00–08:00/);
  assert.match(read.deliveryWindow,/02\/04\/2027 07:00–10:00/);
  assert.equal(read.pickupTz,'America/New_York');
  assert.equal(read.deliveryTz,'America/New_York');
  assert.equal(read.pickupAt,'');
  assert.equal(read.deliveryAt,'');
  assert.equal(read.pu,'SAMPLE PICK');
  assert.equal(read.del,'');
  assert.match(read.deliveryInstructions,/Keep seal intact until receiver check-in\./);
  assert.match(read.deliveryInstructions,/Reference: on bol/i);
  assert.match(read.reeferInstructions,/36F/);
  assert.match(read.pickupInstructions,/21000 lbs/);
  assert.equal(read.warnings.length,0);
});

test('Lange import leaves conflicting or foreign totals for review',async()=>{
  for(const total of ['USD 3,125.61','CAD 3,125.60']){
    const read=await readCompanyRate(await syntheticRate({total}));
    assert.equal(read.identifiedRate,true);
    assert.equal(read.gross,'');
    assert.equal(read.uncertainTotal,true);
  }
});

test('Lange import rejects a PDF with separate BOL paperwork',async()=>{
  const read=await readCompanyRate(await syntheticRate({extraPage:true}));
  assert.equal(read.identifiedRate,false);
  assert.equal(read.invalidDocument,true);
  assert.equal(read.loadNumber,'');
});
