import {PDFDocument, StandardFonts, rgb} from 'pdf-lib';

const ink = rgb(.08,.16,.24), muted = rgb(.28,.37,.45), teal = rgb(.02,.39,.36);
const white = rgb(1,1,1), pale = rgb(.93,.97,.96), rule = rgb(.84,.88,.9);
const left = 38, right = 574, bottom = 742;
const dollars = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money = cents => dollars.format((cents || 0) / 100);
const day = (value, year = true) => value ? new Date(value.slice(0,10) + 'T00:00:00Z').toLocaleDateString('en-US',
  {month:'short',day:'numeric',year:year ? 'numeric' : undefined,timeZone:'UTC'}) : '–';
const period = m => day(m.periodStart) + ' – ' + day(m.periodEnd);
const payee = m => [m.driverName,m.companyName].filter(Boolean).join(' / ');

// The report, settlement and recovery ledger all identify their source on every page.
async function layout(m, title, badge) {
  const pdf = await PDFDocument.create({updateMetadata:false});
  pdf.setTitle(title + ' | ' + m.invoiceId);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  let page;
  function write(value, x, top, size = 10, color = ink, strong = false, width = right-x, alignRight = false) {
    const font = strong ? bold : regular;
    const text = Array.from(String(value).replace(/\s+/g,' ').trim(), c => supported.has(c.codePointAt(0)) ? c : '?').join('');
    // PDF standard fonts draw each glyph at its full advance without pair kerning.
    const units = Array.from(text).reduce((sum,c) => sum + font.widthOfTextAtSize(c,1),0);
    if (units*size > width) size = width / units;
    page.drawText(text,{x:alignRight ? x-units*size : x,y:792-top,size,font,color});
  }
  function end(value, x, y, size = 10, color = ink, width = 120) {
    write(value,x,y,size,color,true,width,true);
  }
  function bar(y, height = .6, color = rule, x = left, width = right-left) {
    page.drawRectangle({x,y:792-y-height,width,height,color});
  }
  function newPage() {
    page = pdf.addPage([612,792]);
    write(m.carrier || 'Narta Express LLC',left,39,10,teal,true,380);
    end(badge,right,39,9,teal,144);
    bar(49,1.4,teal);
    write(title,left,79,22,ink,true,340);
    end(period(m),right,78,10,muted,190);
    write('Amazon Relay invoice ' + m.invoiceId,left,98,9,muted,false,324);
    end(payee(m) || '',right,98,9,muted,204);
  }
  function hero(label, value, caption) {
    bar(114,59,ink);
    write(label,left+14,137,12,white,true,330);
    end(money(value),right-14,153,25,white,168);
    write(caption,left+14,155,9,white,false,330);
  }
  function summary(label, rows, x, y, width) {
    write(label,x,y,9,teal,true);
    rows.forEach(([name,amount],index) => {
      const top = y+20+index*17;
      write(name,x,top,10,ink,false,width-90);
      end(money(amount),x+width,top,10,ink,88);
    });
  }
  function save() {
    const pages = pdf.getPages();
    pages.forEach((p,i) => {
      page = p;
      bar(753);
      write(title+'   /   '+m.invoiceId,left,770,8,muted,false,430);
      end((i+1)+' / '+pages.length,right,770,8,muted);
    });
    return pdf.save();
  }
  newPage();
  return {pdf,write,end,bar,newPage,hero,summary,save};
}

export async function buildRelayPdf(m, workbook = null) {
  const report = workbook != null;
  const {pdf,write,end,bar,newPage,hero,summary,save} = await layout(m,
    report ? 'Amazon Relay report' : 'Amazon Relay settlement',report ? 'SOURCE REPORT' : 'DRAFT');
  // Reverting draft-only extras still creates a distinct immutable wallet
  // version; it must not reuse the bytes of an older, superseded statement.
  if (!report && Number.isSafeInteger(m.draftCostRevision) && m.draftCostRevision>0)
    pdf.setSubject('RoadReady draft cost revision '+m.draftCostRevision);
  const components = [['Base pay',m.baseCents],['Fuel surcharge',m.fuelCents],
    ['Cancellation (TONU)',m.tonuCents],['Other adjustments',m.otherCents]];
  let y;
  if (report) {
    const name = m.invoiceId + '.xlsx';
    await pdf.attach(new Uint8Array(workbook),name,{
      mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      description:'Original Amazon Relay invoice workbook',
    });
    hero('Gross invoice',m.grossCents,'Attached workbook  /  ' + name);
    summary('INVOICE BREAKDOWN',components.slice(0,2),left,196,250);
    summary('ADDITIONAL ITEMS',components.slice(2),322,196,252);
    y = 263;
  } else {
    hero('Net payable to ' + payee(m),m.netCents,
      m.payDate ? 'Proposed pay date  /  '+day(m.payDate)+'   ·   For review' : 'For review before payment');
    const charges = [['Gross invoice',m.grossCents],['Narta fee (' + m.feeBps/100 + '%)',-m.feeCents],
      ['Weekly insurance',-m.insuranceCents],['ELD',-m.eldCents]];
    if (m.recoveryCents > 0) charges.push(['Duplicate payment recovery',-m.recoveryCents]);
    summary('SETTLEMENT',charges,left,196,250);
    summary('INVOICE BREAKDOWN',components,322,196,252);
    y = 291;
    if (m.recoveryCents > 0 || m.recoveryRemainingCents > 0) {
      bar(302,24,pale);
      write('Prior invoice  /  '+m.recoveryInvoiceId,left+9,318,9,teal,false,315);
      end('Remaining balance  '+money(m.recoveryRemainingCents),right-9,318,9,teal,188);
      y = 350;
    }
    if (m.extras?.length) {
      const labels={eld:'ELD setup',drug_test:'Drug test',advance:'Advance',other:'Deduction',credit:'Credit'};
      if (m.extras.length>20) throw Error('Use up to 20 one-time items.');
      write('Additional items',left,y,12,teal,true);
      let extraTotal=0;
      for(const extra of m.extras) {
        y+=17;
        const effect=(extra.kind==='credit'?1:-1)*extra.amountCents;
        extraTotal+=effect;
        write(labels[extra.kind]+': '+extra.description+(extra.reference?' ['+extra.reference+']':''),left,y,9,ink,false,430);
        end(money(effect),right,y,10,ink,96);
      }
      y+=20;
      write('Total additional items',left,y,10,teal,true);
      end(money(extraTotal),right,y,10,teal,96);
      y+=30;
    }
  }
  const blocks = m.items.filter(item => item.type === 'block').length;
  const count = (n,name) => n+' '+name+(n===1 ? '' : 's');
  const pairs = m.items.filter(item => item.type === 'trip' && item.loads?.length === 2).length;
  const counts = [count(m.completedCount,'completed load'),count(m.tripCount,'trip')+(pairs ? ' ('+pairs+' paired)' : ''),m.singleCount+' standalone',
    m.tonuCount+' TONU',...(blocks ? [count(blocks,'block')] : [])];
  const grouped = m.items.some(item => item.loads?.length);
  function table(continued = false) {
    write(continued ? 'Load detail (continued)' : 'Load detail',left,y,14,ink,true);
    end(counts.join('   /   '),right,y,9,teal,360);
    if (grouped) {
      y += 16;
      write('Trip and block totals include the indented loads. Each load shows the amount listed on its own invoice row.',left,y,9,muted);
    }
    y += 10;
    bar(y,20,pale);
    for (const [label,x] of [['END DATE',46],['TYPE',109],['AMAZON ID',194],['ROUTE',327]])
      write(label,x,y+13,8,teal,true);
    end('GROSS PAY',566,y+13,8,teal);
    y += 20;
  }
  function more() {
    newPage();
    y = 127;
    table(true);
  }
  function detail(item, label, child = false) {
    // An aggregate route can contain a long list of the same routes printed below it.
    const route = item.loads?.length && item.route?.length > 30 ? 'See loads below' : item.route || '–';
    const routes = route.match(/.{1,28}/gu);
    const ids = item.id.match(/.{1,18}/g);
    const height = (child ? 15 : 17)+11*(Math.max(routes.length,ids.length)-1);
    return {item,label,child,routes,ids,height};
  }
  function row({item,label,child,routes,ids,height}) {
    const size = child ? 9 : 9.5, color = child ? muted : ink;
    if (child) bar(y,height,teal,111,1.3);
    write(day(item.date,false),46,y+11,size,color);
    write(label,child ? 121 : 109,y+11,size,color,!child,74);
    ids.forEach((id,i) => write(id,194,y+11+i*11,size,color,!child,125));
    routes.forEach((route,i) => write(route,327,y+11+i*11,size,color,false,147));
    end(money(item.grossCents),566,y+11,size,color,84);
    y += height;
  }
  if (y>bottom-65) { newPage(); y=127; }
  table();
  const kinds = {trip:'Trip total',block:'Block total',single:'Standalone',tonu:'TONU'};
  m.items.forEach((item,index) => {
    const rows = [detail(item,kinds[item.type]),...(item.loads || []).map((load,i) => detail(load,'Load '+(i+1),true))];
    const reserve = index === m.items.length-1 ? 30 : 0;
    const height = rows.reduce((sum,r) => sum+r.height,reserve);
    // Keep ordinary groups together. A longer group can span pages with its ID repeated.
    if (index && y+height > bottom && (height <= 535 || y+rows[0].height+(rows[1]?.height || 0) > bottom)) more();
    for (const [i,r] of rows.entries()) {
      if (y+r.height+(i === rows.length-1 ? reserve : 0) > bottom) {
        more();
        if (i) {
          write('Continued from '+item.id,left+8,y+12,9,teal,true);
          y += 18;
        }
      }
      row(r);
    }
    bar(y);
  });
  bar(y,27,pale);
  write('Invoice total',46,y+18,10,teal,true);
  end(money(m.grossCents),566,y+18,11,teal);
  return save();
}

export async function buildRecoveryPdf(m) {
  const {write,end,bar,hero,summary,newPage,save} = await layout(m,'Duplicate payment recovery','DRAFT');
  hero('Remaining balance',m.recoveryRemainingCents,
    m.recoveryRemainingCents > 0 ? 'Carry this balance to the next settlement.' : 'No further deduction is due for this invoice.');
  summary('RECOVERY LEDGER',[['Opening balance',m.recoveryOpeningCents],
    ['Deduction in this draft',-m.recoveryCents],['Remaining balance',m.recoveryRemainingCents]],left,208,536);
  bar(281);
  write('Original authorization',left,311,14,ink,true);
  write('Original Relay invoice  /  ' + m.recoveryInvoiceId,left,334,10,ink,true);
  const original = m.recoveryPeriodStart && m.recoveryPeriodEnd ?
    period({periodStart:m.recoveryPeriodStart,periodEnd:m.recoveryPeriodEnd}) : null;
  const authorization = ['Authorized',m.recoveryAuthorizedBy && 'by '+m.recoveryAuthorizedBy,
    m.recoveryAuthorizedOn && 'on '+day(m.recoveryAuthorizedOn)].filter(Boolean).join(' ');
  write([original,authorization].filter(Boolean).join('   /   '),left,351,10,muted);
  write('The original settlement was reported issued twice. Authorization covers one extra net payment.',left,379);
  write('Check clearing was unverified at authorization. Credit any returned or voided amount first.',left,396);
  write('Apply only the available net after regular charges. Stop deductions when the balance reaches zero.',left,413);
  let y = 453;
  for (const entry of [...(m.recoveryHistory || []),m]) {
    if (y+36 > bottom) { newPage(); y = 132; }
    if (y === 453 || y === 132) {
      write('Settlement history',left,y,14,ink,true);
      y += 14;
    }
    bar(y);
    write(entry === m ? 'This draft' : 'Prior settlement',left,y+19,9,teal,true);
    write(period(entry),134,y+19,9,ink,false,122);
    write(entry.invoiceId,265,y+19,9,ink,false,223);
    end(money(-entry.recoveryCents),right,y+19,10,ink,82);
    y += 32;
  }
  return save();
}
