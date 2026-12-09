// Read the labelled amounts in RoadReady's saved Relay draft. Skip other
// layouts: the original document remains the authority for historical invoices.
export function relayDraftBreakdown(items, {invoiceId, grossCents, netCents}) {
  const text = items.map(item => item.str?.trim()).filter(Boolean);
  if (!text.includes('Amazon Relay settlement') ||
      !text.some(line => line.toLowerCase() === 'amazon relay invoice ' + invoiceId.toLowerCase())) return null;

  const header = text.indexOf('Gross invoice');
  if (header < 0 || text.lastIndexOf('Gross invoice') !== header) return null;
  const [, gross, feeLabel, fee, insuranceLabel, insurance, eldLabel, eld] = text.slice(header, header + 8);
  if (!/^Narta fee \(\d+(?:\.\d+)?%\)$/.test(feeLabel) ||
      !/^Weekly insurance(?: \([^()]+\))?$/.test(insuranceLabel) || eldLabel !== 'ELD') return null;

  function cents(value) {
    const match = /^([-−]?)\$((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})$/.exec(value || '');
    if (!match) return null;
    const parsed = Number((match[1] ? '-' : '') + match[2].replaceAll(',', '') + match[3]);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  const amounts = [gross, fee, insurance, eld].map(cents);
  const recoveryLabel = 'Duplicate payment recovery';
  let after=header+8;
  if (text.includes(recoveryLabel)) {
    if (text[header + 8] !== recoveryLabel || text.lastIndexOf(recoveryLabel) !== header + 8) return null;
    amounts.push(cents(text[header + 9]));
    after+=2;
  }
  if (amounts.some(n => n === null) || amounts.slice(1).some(n => n > 0)) return null;
  const extras=[];
  let extraTotal=0;
  if(text.includes('Additional items')){
    // The PDF writes its source invoice breakdown (and optional recovery
    // balance) between the baseline charges and the additional-item table.
    const extraHeading=text.indexOf('Additional items');
    if(extraHeading<after || text.lastIndexOf('Additional items')!==extraHeading)return null;
    after=extraHeading+1;
    while(after<text.length && text[after]!=='Total additional items'){
      if(extras.length>=20 || !/^(ELD setup|Drug test|Advance|Deduction|Credit): \S/.test(text[after]))return null;
      const pieces=[text[after++]];
      while(after<text.length && cents(text[after])===null){
        if(text[after]==='Total additional items' || /^(?:ELD setup|Drug test|Advance|Deduction|Credit): /.test(text[after]))return null;
        pieces.push(text[after++]);
      }
      const value=cents(text[after++]),label=pieces.join(' '),credit=label.startsWith('Credit: ');
      if(value===null || (credit?value<=0:value>=0))return null;
      extras.push({label,cents:value});extraTotal+=value;
    }
    if(text[after]!=='Total additional items' || text.indexOf('Total additional items')!==after ||
        text.lastIndexOf('Total additional items')!==after || cents(text[after+1])!==extraTotal)return null;
  }
  const heading = text.findIndex(line => /^Net payable to\s+\S/.test(line));
  const net = heading >= 0 ? cents(text[heading + 1]) : null;
  if (net === null || amounts.reduce((sum, n) => sum + n, 0)+extraTotal !== net ||
      (grossCents != null && amounts[0] !== grossCents) || (netCents != null && net !== netCents)) return null;
  return {gross:amounts[0], fee:amounts[1], insurance:amounts[2], eld:amounts[3], ...(amounts.length === 5 ? {recovery:amounts[4]} : {}),
    ...(extras.length?{extras,extraTotal}:{}),net,feeLabel};
}

export async function readRelayDraft(blob, period) {
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({data:await blob.arrayBuffer(), isEvalSupported:false});
  try {
    const pdf = await task.promise;
    const items=[];
    for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber++){
      const page=await pdf.getPage(pageNumber);
      items.push(...(await page.getTextContent()).items);
    }
    return relayDraftBreakdown(items,period);
  } finally {
    await task.destroy();
  }
}
