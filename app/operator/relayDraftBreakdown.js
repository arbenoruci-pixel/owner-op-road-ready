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
  if (text.includes(recoveryLabel)) {
    if (text[header + 8] !== recoveryLabel || text.lastIndexOf(recoveryLabel) !== header + 8) return null;
    amounts.push(cents(text[header + 9]));
  }
  if (amounts.some(n => n === null) || amounts.slice(1).some(n => n > 0)) return null;
  const heading = text.findIndex(line => /^Net payable to\s+\S/.test(line));
  const net = heading >= 0 ? cents(text[heading + 1]) : null;
  if (net === null || amounts.reduce((sum, n) => sum + n, 0) !== net ||
      (grossCents != null && amounts[0] !== grossCents) || (netCents != null && net !== netCents)) return null;
  return {gross:amounts[0], fee:amounts[1], insurance:amounts[2], eld:amounts[3], ...(amounts.length === 5 ? {recovery:amounts[4]} : {}), net, feeLabel};
}

export async function readRelayDraft(blob, period) {
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const task = pdfjs.getDocument({data:await blob.arrayBuffer(), isEvalSupported:false});
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    return relayDraftBreakdown((await page.getTextContent()).items, period);
  } finally {
    await task.destroy();
  }
}
