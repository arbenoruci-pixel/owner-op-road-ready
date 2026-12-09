// Read one original, or the two complementary TQL PDFs for one load.
// Source files are kept byte-for-byte as attachments inside a combined packet.
import {checkRateFile} from './companyRateDispatch.js';
import {parseCompanyRatePages,readCompanyRate} from './companyRateReader.js';
import {tqlPacketIdentity} from './tqlRateLayout.js';

const maxBytes=12582912;

export async function readCompanyRateFiles(inputs,{signal,onPages}={}){
  signal?.throwIfAborted();
  const selected=Array.from(inputs||[]);
  if(!selected.length||selected.length>2)
    throw Error('Choose one PDF, or a TQL rate confirmation and its driver instructions together.');
  if(selected.reduce((sum,file)=>sum+(file?.size||0),0)>maxBytes)
    throw Error('Choose PDFs totaling up to 12 MB.');
  const sources=[];
  for(const input of selected){
    const file=await checkRateFile(input);
    let pages;
    const reading=await readCompanyRate(file,{signal,onPages:value=>{pages=value;}});
    signal?.throwIfAborted();
    sources.push({file,reading,pages});
  }
  if(sources.length===1){
    const {file,reading,pages}=sources[0];
    onPages?.(pages);
    return {file,reading,pages,sourceNames:[file.name]};
  }
  const identities=sources.map(source=>tqlPacketIdentity(source.pages||[]));
  if(identities.some(id=>!id||id.invalidDocument||!id.loadNumber))
    throw Error('These PDFs could not be matched to one TQL load. Open them separately and check their TQL PO numbers.');
  if(identities[0].loadNumber!==identities[1].loadNumber)
    throw Error('These PDFs have different TQL PO numbers. Import each load separately.');
  if(identities.filter(id=>id.hasRate).length!==1||identities.filter(id=>id.hasCdi).length!==1)
    throw Error('Select one TQL rate confirmation and its matching driver instructions. Check for duplicate or revised copies.');
  const pages=sources.flatMap((source,sourceIndex)=>source.pages.map(page=>({...page,
    observations:page.observations.map(observation=>({...observation,
      sourceImageId:'packet-source-'+(sourceIndex+1)+'-'+observation.sourceImageId,
    })),
  }))).map((page,i)=>({...page,number:i+1}));
  if(pages.length>200)throw Error('The combined PDF exceeds the 200-page reader limit.');
  const reading=parseCompanyRatePages(pages);
  if(reading.invalidDocument||!reading.identifiedRate)
    throw Error('The PDFs contain conflicting load details. Check the originals and import each load separately.');
  const {PDFDocument}=await import('pdf-lib');
  signal?.throwIfAborted();
  const packet=await PDFDocument.create({updateMetadata:false});
  for(const [i,{file}] of sources.entries()){
    signal?.throwIfAborted();
    const bytes=await file.arrayBuffer();
    const original=await PDFDocument.load(bytes,{updateMetadata:false});
    for(const page of await packet.copyPages(original,original.getPageIndices()))packet.addPage(page);
    // Copying pages cannot preserve a source PDF's digital signature. Retain
    // its exact signed bytes independently, without claiming the new PDF is signed.
    await packet.attach(bytes,String(i+1).padStart(2,'0')+'-'+file.name,{
      mimeType:'application/pdf',description:'Original source PDF '+(i+1),
    });
  }
  const bytes=await packet.save();
  signal?.throwIfAborted();
  if(bytes.length>maxBytes)
    throw Error('The combined PDF with its original attachments exceeds 12 MB. Choose smaller source PDFs.');
  const file=await checkRateFile(new File([bytes],'TQL-'+identities[0].loadNumber+'-rate-and-driver-instructions.pdf',{type:'application/pdf'}));
  onPages?.(pages);
  return {file,reading,pages,sourceNames:sources.map(source=>source.file.name)};
}
