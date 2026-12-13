import {PDFDocument, StandardFonts, rgb} from 'pdf-lib';

const ink = rgb(.08,.12,.18);
const muted = rgb(.29,.34,.4);
const rule = rgb(.83,.86,.89);
const left = 46, right = 566;

export async function buildWeeklySummaryPdf({title, operatorName, week, status, amountLabel, amount, rows = []}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title + ' · ' + week);
  pdf.setAuthor('Narta Express LLC');
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(normal.getCharacterSet());
  let page, y;

  function newPage() {
    page = pdf.addPage([612,792]);
    page.drawText('NARTA EXPRESS LLC', {x:left,y:749,size:11,font:bold,color:muted});
    page.drawLine({start:{x:left,y:737},end:{x:right,y:737},color:rule,thickness:.8});
    y = 698;
  }

  async function paragraph(raw, font, size, color, indent = 0) {
    const value = String(raw ?? '').replace(/\s+/gu,' ').trim();
    if (!value) return;
    const max = right-left-indent;
    // Standard PDF fonts cover most statement text; draw unsupported names in
    // the browser's Unicode font without transliterating or dropping letters.
    const raster = Array.from(value).some(char => !supported.has(char.codePointAt(0)));
    const canvas = raster ? document.createElement('canvas') : null;
    const ctx = canvas?.getContext('2d');
    const style = (font === bold ? 'bold ' : '') + size * 3 + 'px sans-serif';
    if (raster && !ctx) throw Error('PDF text rendering unavailable');
    if (ctx) ctx.font = style;
    const width = s => ctx ? ctx.measureText(s).width/3 : font.widthOfTextAtSize(s,size);
    const lines = [];
    let current = '';
    for (const word of value.split(' ')) {
      if (current && width(current+' '+word) > max) { lines.push(current); current=''; }
      if (width(word) > max) {
        for (const ch of word) {
          if (current && width(current+ch)>max) { lines.push(current); current=''; }
          current+=ch;
        }
      } else current += (current ? ' ' : '') + word;
    }
    if (current) lines.push(current);
    for (const line of lines) {
      if (y < 58) newPage();
      if (ctx) {
        canvas.width = Math.ceil(max*3);
        canvas.height = Math.ceil((size+7)*3);
        ctx.font=style;
        ctx.fillStyle='#182433';
        ctx.fillText(line,0,size*3);
        const png = await pdf.embedPng(canvas.toDataURL('image/png'));
        page.drawImage(png,{x:left+indent,y:y-7,width:canvas.width/3,height:canvas.height/3});
      } else page.drawText(line,{x:left+indent,y,size,font,color});
      y-=size+5;
    }
  }

  newPage();
  await paragraph(title,bold,24,ink);
  await paragraph(operatorName,normal,14,ink);
  await paragraph(week,normal,12,muted);
  if (status) await paragraph(status,bold,11,muted);
  y -= 15;
  await paragraph(amountLabel,normal,13,muted);
  // The following 28pt baseline needs its own clearance from the 13pt label.
  y -= 15;
  await paragraph(amount,bold,28,ink);
  y -= 12;
  for (const [label,rawValue] of rows) {
    const value = String(rawValue ?? '').replace(/^−/,'-');
    if (y<95) newPage();
    page.drawLine({start:{x:left,y:y+5},end:{x:right,y:y+5},color:rule,thickness:.6});
    y -= 12;
    if (Array.from(label+value).every(ch => supported.has(ch.codePointAt(0)))) {
      const valueWidth = bold.widthOfTextAtSize(value,13);
      if (normal.widthOfTextAtSize(label,12) + valueWidth + 25 <= right-left) {
        page.drawText(label,{x:left,y,size:12,font:normal,color:muted});
        page.drawText(value,{x:right-valueWidth,y,size:13,font:bold,color:ink});
        y-=21;
        continue;
      }
    }
    await paragraph(label,normal,11,muted);
    await paragraph(value,bold,13,ink);
    y -= 5;
  }
  const pages = pdf.getPages();
  pages.forEach((p,index) => p.drawText((index+1)+' / '+pages.length,{x:left,y:30,size:9,font:normal,color:muted}));
  return pdf.save();
}
