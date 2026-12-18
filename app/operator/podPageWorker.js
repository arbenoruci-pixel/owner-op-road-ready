import {processPhoto, renderCrop, renderLiveFrame} from './podPageRenderer.js';

self.onmessage = async ({data}) => {
  try {
    if (data.operation === 'live-frame') {
      self.postMessage({value: await renderLiveFrame(data.file, data.corners, data.enhance)});
      return;
    }
    const value = data.operation === 'crop'
      ? await renderCrop(data.file, data.rotation, data.corners, null, data.aspectFromEdges, data.enhance)
      : await processPhoto(data.file, data.source, data.capture, data.aspectFromEdges, data.receiptShape);
    self.postMessage({value});
  } catch (error) {
    self.postMessage({error: error.message || 'Could not process the POD photo.'});
  }
};
