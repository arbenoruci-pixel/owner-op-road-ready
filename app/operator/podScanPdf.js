import { MAX_PHOTO_PAGES, MAX_POD_PHOTO_PAGES, checkCancelled, photoPagesToPdf } from '../../scripts/v110328/scanIntake.js';
import { MAX_BOL_BYTES } from './pickupBol.js';

const EXPORT_SETTINGS = [
  { longEdge: 3000, quality: .91 },
  { longEdge: 2400, quality: .84 },
  { longEdge: 1950, quality: .8 },
  { longEdge: 1550, quality: .76 },
];

async function fitPage(page, budget, purpose, signal) {
  const adaptive = purpose === 'pod';
  if (page.file.size <= budget) return page;

  const url = URL.createObjectURL(page.file);
  const image = new Image();
  const canvas = document.createElement('canvas');
  let best = page;
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('This page could not be opened. Retake it and try again.'));
      image.src = url;
    });
    const longEdge = Math.max(image.naturalWidth, image.naturalHeight);
    let drawnEdge = 0;
    async function encode(edge, quality) {
      checkCancelled(signal);
      if (edge !== drawnEdge) {
        const scale = Math.min(1, edge / longEdge);
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('Could not prepare the PDF on this device. Choose an existing PDF instead.');
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        drawnEdge = edge;
      }
      const file = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (file?.type !== 'image/jpeg' || !file.size) {
        if (!adaptive) return Infinity;
        throw new Error('Could not encode this page. Your scan is still open. Try the upload again.');
      }
      if (file.size < best.file.size) {
        best = { file, width: canvas.width, height: canvas.height };
      }
      return file.size;
    }
    // Keep native barcode modules when a modest JPEG quality reduction alone
    // fits the attachment. Dense multi-page packets still use measured resizing.
    if (longEdge > 3000 && page.file.size <= budget * 5) {
      const nativeBytes = await encode(longEdge, .88);
      if (nativeBytes <= budget || (nativeBytes <= budget * 1.6 && await encode(longEdge, .75) <= budget)) return best;
    }
    if (adaptive) {
      // Test the actual JPEG encoder on this device. Preserve detail in print
      // and signatures by lowering JPEG quality before reducing resolution.
      let edge = Math.min(longEdge, 3000, Math.ceil(Math.sqrt(budget * 40)));
      let bytes = await encode(edge, .87);
      for (const [quality, detailEdge] of [[.66, 1900], [.46, 1600], [.34, 1550], [.20, 1450]]) {
        if (bytes <= budget) break;
        const estimatedEdge = Math.floor(edge * Math.sqrt(budget / bytes) * .98);
        edge = Math.min(edge, Math.max(detailEdge, estimatedEdge));
        bytes = await encode(edge, quality);
      }
      // Dense photos or an encoder with a higher quality floor can still run
      // over budget. Reduce from the measured output, always using the original.
      while (bytes > budget && edge > 1) {
        edge = Math.max(1, Math.floor(edge * Math.min(.9, .95 * Math.sqrt(budget / bytes))));
        bytes = await encode(edge, .20);
      }
    } else {
      for (const setting of EXPORT_SETTINGS) {
        await encode(setting.longEdge, setting.quality);
        if (best.file.size <= budget) break;
      }
    }
    return best;
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 1;
  }
}

export async function buildPodScanPdf(pages, loadLabel = '', purpose = 'pod', signal) {
  checkCancelled(signal);
  const label = purpose === 'maintenance' ? 'receipt' : purpose === 'bol' ? 'BOL' : 'POD';
  const maxBytes = purpose === 'bol' ? MAX_BOL_BYTES : 3 * 1024 * 1024;
  const tooLarge = `The complete ${label} exceeds ${purpose === 'bol' ? '2.9 MB' : '3 MiB'}. Retake photos against a plain background in good light or choose a smaller PDF containing all pages.`;
  const pageLimit = purpose === 'pod' ? MAX_POD_PHOTO_PAGES : MAX_PHOTO_PAGES;
  if (!pages.length || pages.length > pageLimit) {
    throw new Error(`Choose between 1 and ${pageLimit} pages for this ${label}.`);
  }
  const images = pages.map(({ preview, width, height }) => {
    if (preview?.type !== 'image/jpeg' || !preview.size ||
        !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new Error('A scan is missing its image. Retake the page and try again.');
    }
    return { file: preview, width, height };
  });
  const now = new Date();
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  const loadNumber = String(loadLabel ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-/, '').slice(0, 48).replace(/-$/, '');
  const name = [purpose === 'maintenance' ? 'Maintenance-receipt' : label, loadNumber, date].filter(Boolean).join('-') + '.pdf';
  if (images.reduce((total, page) => total + page.file.size, 0) <= maxBytes) {
    const pdf = await photoPagesToPdf(images, name);
    if (pdf.size <= maxBytes) return pdf;
  }

  // Small originals keep their bytes. Their unused budget goes to denser pages.
  const order = images.map((_, i) => i).sort((a, b) => images[a].file.size - images[b].file.size);
  // Reserve room for the grown POD page tree, image descriptors and xref.
  const pdfOverhead = purpose === 'pod' ? 1024 + 640 * images.length : 16 * 1024;
  let remaining = maxBytes - pdfOverhead;
  for (const [position, index] of order.entries()) {
    const budget = Math.floor(remaining / (order.length - position));
    checkCancelled(signal);
    const page = await fitPage(images[index], budget, purpose, signal);
    images[index] = page;
    remaining -= page.file.size;
    if (remaining < -pdfOverhead) throw new Error(tooLarge);
  }
  const pdf = await photoPagesToPdf(images, name);
  if (pdf.size > maxBytes) throw new Error(tooLarge);
  return pdf;
}
