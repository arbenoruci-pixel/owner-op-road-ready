// Synthetic TQL-style forms. No real loads, addresses or contact details.
const cell=(text,x,y,width=.17)=>({text,confidence:1,box:{x,y,width,height:.012}});
const page=(lines,number=1)=>({number,observations:[{source:'pdf-text-layer',sourceImageId:'tql-fixture-'+number,lines}]});
const contacts=y=>[
  cell('TQL CONTACT INFO',.08,y,.22),
  ...['Name','Phone','Email','Fax'].map((s,i)=>cell(s,[.06,.31,.54,.78][i],y+.025,.1)),
  cell('Example Agent',.06,y+.045),cell('800-555-0100 x12345',.31,y+.045),cell('fixture@tql.com',.54,y+.045),
  cell('5135550101',.78,y+.045),cell('CARRIER CONTACT',.08,y+.07,.23),
  cell('Name',.06,y+.09),cell('Sample Fleet',.06,y+.11),cell('carrier@example.test',.40,y+.11,.22),
];
const equipment=y=>[
  cell('LOAD INFORMATION',.08,y,.25),
  cell('Mode',.06,y+.025),cell('Trailer Type',.20,y+.025),cell('Trailer Size',.39,y+.025),
  cell('FTL',.06,y+.045),cell('Van',.20,y+.045),cell('48 ft or 53 ft',.39,y+.045),
  cell('Special Temp Instructions',.06,y+.065,.3),
];
export function tqlRatePages({po='78123456',gross='1450.00',deliveryNote='NEED TO SET'}={}){
  const amount='$'+Number(gross).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const first=[cell('TQL RATE CONFIRMATION FOR PO# '+po,.40,.03,.55),
    cell('TO ENSURE PROMPT PAYMENT, SUBMIT THIS RATE CONFIRMATION, COMPLETE BOL(S)/POD, RECEIPTS',.05,.07,.88),
    cell('AND OTHER APPLICABLE PAPERWORK WITHIN 24 HOURS OF DELIVERY TO CINVOICES@TQL.COM. FOR',.05,.085,.88),
    cell('OTHER OPTIONS, SEE NEXT PAGE.',.05,.10,.36),...contacts(.13),
    cell('Address',.06,.27),cell('FACTOR EXAMPLE, PO BOX 999, SAMPLE, SD 57042',.06,.29,.65),
    ...equipment(.32),cell('Rate',.06,.42),cell('Type',.23,.42),cell('Unit',.50,.42),cell('Quantity',.68,.42),cell('Total',.83,.42,.1),
    cell(amount,.06,.44),cell('Line Haul',.23,.44),cell('Flat',.50,.44),cell('1.0000',.68,.44),cell(amount,.83,.44,.12),
    cell('Total: '+amount+' USD',.65,.47,.29),
    cell('Pick-up Location',.06,.52,.22),cell('Date',.49,.52),cell('Time',.72,.52),
    cell('Hainesport, NJ',.06,.54),cell('12/9/2026',.49,.54),cell('FCFS 12:00 to 15:00',.72,.54,.22),
    cell('Commodities:',.06,.58),cell('Pick Up #',.06,.60),cell('Commodity',.40,.60),
    cell('1',.06,.62),cell('Sample machinery parts',.40,.62,.26),
    cell('Delivery Location',.06,.67,.24),cell('Date',.49,.67),cell('Time',.72,.67),
    cell('Amherst, NY',.06,.69),cell('12/10/2026',.49,.69),cell('Appt 00:00'+(deliveryNote?' Note:'+deliveryNote:''),.72,.69,.24),
    cell('CARRIER RESPONSIBLE FOR',.06,.73,.35),cell('Unloading',.06,.76,.1),cell('None w/ valid unloading receipt',.17,.76,.29),
    cell('Pallet Exchange',.49,.76),cell('None',.66,.76,.07),cell('Estimated Weight',.06,.80,.22),cell('12000',.31,.80),
    cell('TQL Privacy Policy: www.tql.com/privacy',.06,.94,.45)];
  const second=[cell('TQL PO# '+po,.06,.03),
    cell('MUST MAKE PICKUP / DELIVERY DATES / APPT TIMES // CALL WITH DELAYS',.10,.10,.82),
    cell("NO HOLES OR CRACKS IN TRAILER | TRACKING REQ'D",.10,.13,.65),
    cell("DEDICATED TRUCK REQ'D",.10,.16,.34),
    cell('Carrier Requirements:',.06,.20,.26),
    cell('This shipment is subject to a No Redirect Order. Deliver only to the CDI destination.',.10,.23,.82),
    cell('Late delivery may result in non-payment of freight charges.',.10,.26,.70),
    cell('TQL Privacy Policy: www.tql.com/privacy',.06,.30,.45),
    cell('TQL must approve all accessorial terms/charges in advance and in writing.',.06,.35,.86),
    cell('Detention payment does not begin for at least 3 hours. Notify TQL at least 30 minutes before detention.',.06,.38,.89),
    cell('TQL Privacy Policy: www.tql.com/privacy',.06,.94,.45)];
  return [page(first),page(second,2)];
}

export function tqlCdiPages({po='78123456',pickupRef='DEMO-202612-0102',deliveryNote='NEED TO SET'}={}){
  const split=pickupRef.lastIndexOf('-')+1;
  return [page([
    cell('DRIVER/CARRIER INFORMATION SHEET TQL PO# '+po,.25,.03,.70),...contacts(.07),...equipment(.23),
    cell('PICKUPS',.08,.33),
    ...['Shed','City','State Zip','PU#','Date','Time'].map((s,i)=>cell(s,[.06,.27,.40,.52,.64,.73][i],.36,.08)),
    cell('Example Origin',.06,.385,.18),cell('Hainesport',.27,.385,.11),cell('NJ',.40,.385,.025),cell('08036',.45,.388,.045),
    cell(pickupRef.slice(0,split),.52,.382,.11),cell(pickupRef.slice(split),.52,.398,.06),
    cell('12/9/2026',.64,.388,.075),cell('FCFS 12:00 to 15:00',.73,.382,.23),
    cell('Information:',.27,.42),cell('Example Origin',.27,.44),cell('110 Sample Blvd',.27,.456,.22),
    cell('Hainesport, NJ 08036',.27,.472,.25),
    cell('Commodities:',.27,.50),cell('Quantity',.27,.52),cell('Unit',.38,.52),cell('Commodity',.49,.52),
    cell('1',.27,.54),cell('Truckload',.38,.54),cell('Sample machinery parts',.49,.54,.32),
    cell('DROPS',.08,.58),
    ...['Consignee','City','State Zip','Delivery PO','Date','Time'].map((s,i)=>cell(s,[.06,.27,.40,.52,.64,.73][i],.61,.09)),
    cell('EXAMPLE RECEIVER',.06,.635,.18),cell('(AMHERST, NY)',.06,.651,.17),
    cell('Amherst',.27,.642,.11),cell('NY',.40,.642,.025),cell('14228',.45,.645,.045),
    cell('12/10/2026',.64,.645,.075),cell('Appt 00:00',.73,.635,.15),
    ...(deliveryNote?[cell('Note:'+deliveryNote,.73,.651,.23)]:[]),
    cell('Information:',.27,.68),cell('220 Example Dr. STE 4',.27,.70,.30),cell('Amherst, NY 14228',.27,.716,.25),
    cell('Page 1 of 1',.21,.78,.15),
  ])];
}
