import {PDFArray, PDFName, PDFRawStream} from 'pdf-lib';

// Only run on the in-memory output after copyPages. No source is rewritten.
// Flate stores the same bytes, including intact JPEG scans, without re-encoding.
export async function compactCopiedStreams(pdf) {
  const ctx=pdf.context, name=PDFName.of;
  const filterKey=name('Filter'), dct=name('DCTDecode'), flate=name('FlateDecode');
  for (const [ref, stream] of ctx.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream) || stream.getContentsSize()<1024) continue;
    const dict=stream.dict, filter=dict.get(filterKey);
    if (['F','DecodeParms','DP','FDecodeParms','FFilter'].some(k=>dict.has(name(k)))) continue;
    const subtype=dict.get(name('Subtype')), type=dict.get(name('Type'));
    if (type && type!==name('XObject') || subtype && subtype!==name('Image') && subtype!==name('Form')) continue;
    if (filter && (subtype!==name('Image') || !(filter===dct ||
        filter instanceof PDFArray && filter.size()===1 && filter.get(0)===dct))) continue;
    const raw=stream.getContents();
    let compressed;
    try {
      if (typeof CompressionStream==='function') {
        const zipped=new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
        compressed=new Uint8Array(await new Response(zipped).arrayBuffer());
      } else compressed=ctx.flateStream(raw).getContents();
    } catch { continue; }  // Failure to optimize must never drop a document.
    if (compressed.length+64>=raw.length) continue;
    const copy=dict.clone(ctx);
    copy.set(filterKey,filter?ctx.obj([flate,dct]):flate);
    ctx.assign(ref,PDFRawStream.of(copy,compressed));
  }
}
