import {crc32} from 'node:zlib';
import {createHash,randomUUID} from 'node:crypto';
import {parseRelayWorkbook} from '../../lib/rr-lease/relay-workbook.js';
import {buildRelayPdf} from '../../lib/rr-lease/relay-pdf.js';

export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function zip(parts) {
  const local=[],directory=[];let offset=0;
  for(const [path,xml] of Object.entries(parts)) {
    const name=Buffer.from(path),bytes=Buffer.from(xml),header=Buffer.alloc(30),record=Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(crc32(bytes),14);
    header.writeUInt32LE(bytes.length,18);header.writeUInt32LE(bytes.length,22);header.writeUInt16LE(name.length,26);
    record.writeUInt32LE(0x02014b50);header.copy(record,6,4);record.writeUInt32LE(offset,42);
    local.push(header,name,bytes);directory.push(record,name);offset+=header.length+name.length+bytes.length;
  }
  const end=Buffer.alloc(22),central=Buffer.concat(directory);end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length/2,8);end.writeUInt16LE(directory.length/2,10);
  end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,central,end]);
}
const sheet=rows=>'<worksheet><sheetData>'+rows.map((row,i)=>'<row>'+row.map((v,j)=>
  '<c r="'+String.fromCharCode(65+j)+(i+1)+'" t="inlineStr"><is><t>'+String(v).replaceAll('&','&amp;')+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>';

export async function fixture() {
  const invoiceId='EX-COST-100';
  const workbook=zip({
    'xl/workbook.xml':'<sheets><sheet name="Payment Summary" r:id="s"/><sheet name="Payment Details" r:id="d"/></sheets>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml" Type="test/worksheet"/><Relationship Id="d" Target="worksheets/sheet2.xml" Type="test/worksheet"/></Relationships>',
    'xl/worksheets/sheet1.xml':sheet([
      ['Carrier:','','Fixture Carrier','Invoice #::',invoiceId],['Work period::','Jan 4 - Jan 10, 2026'],
      ['Invoice total::','1000.00'],['Item','Completed','Cancelled','Base','Accesorials','Total'],
      ['Trips*','0','0','0','0','0'],['Single Loads**','1','0','1000','0','1000'],['Total','1000'],
      ['Adjustment & Deductions Total:','0'],['Total','1000']]),
    'xl/worksheets/sheet2.xml':sheet([
      ['Invoice Number','Block ID','Trip ID','Load ID','End Date','Route','Item Type','Base Rate','Fuel Surcharge','Tolls','Detention','TONU','Others','Gross Pay','Driver Name','Operator Type'],
      [invoiceId,'','','EX-LOAD-ONE','Jan 7, 2026','AAA1->BBB2','LOAD - COMPLETED','1000',0,0,0,0,0,'1000'],
      [...Array(13).fill(''),'1000']]),
  });
  const source=parseRelayWorkbook(workbook),operatorId=randomUUID(),reportId=randomUUID(),draftId=randomUUID();
  const quote={operatorId,invoiceId,periodStart:source.periodStart,periodEnd:source.periodEnd,
    driverName:'Example Driver',companyName:'Example Trucking',carrierName:'Fixture Carrier',payDate:'2026-01-15',
    grossCents:100000,feeBps:800,feeCents:8000,insuranceCents:30000,eldCents:1000,recoveryCents:20000,
    recoveryOpeningCents:20000,recoveryRemainingCents:0,recoveryInvoiceId:'PRIOR-REF',netCents:41000,workbookSha:digest(workbook)};
  const reportBytes=await buildRelayPdf({...source,...quote},workbook),draftBytes=await buildRelayPdf({...source,...quote});
  const base=Object.fromEntries(['grossCents','feeCents','insuranceCents','eldCents','recoveryCents','netCents'].map(k=>[k,quote[k]]));
  const context={editable:true,operatorId,reportId,draftId,revision:0,stamp:digest('baseline'),invoiceId,
    periodStart:source.periodStart,periodEnd:source.periodEnd,quote,base,extras:[],netCents:quote.netCents,
    report:{id:reportId,sha256:digest(reportBytes),byteSize:reportBytes.length,chunkCount:Math.ceil(reportBytes.length/49152)}};
  return {source,workbook,quote,reportBytes,draftBytes,context};
}
