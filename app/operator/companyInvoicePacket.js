import {buildCompanyInvoicePacketCore} from '../../supabase/functions/_shared/invoice-packet-core.js';

// Use the browser's orientation-aware image decoder for camera photos.
async function addPhoto(pdf,file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))
    throw Error('Open the document in AI Scan and save a PDF first.');
  const image=new Image(),canvas=document.createElement('canvas'),url=URL.createObjectURL(file);
  try{
    image.src=url;
    await image.decode();
    const width=image.naturalWidth,height=image.naturalHeight;
    if(!width||!height||width*height>100000000)throw Error();
    const scale=Math.min(1,3600/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.95));
    const photo=await pdf.embedJpg(await jpeg.arrayBuffer());
    const fit=photo.scaleToFit(592,772);
    pdf.addPage([612,792]).drawImage(photo,{x:(612-fit.width)/2,y:(792-fit.height)/2,...fit});
  }catch{throw Error('The photo could not be opened. Check the file in AI Scan.');}
  finally{URL.revokeObjectURL(url);canvas.width=canvas.height=1;}
}

export const buildCompanyInvoicePacket=input=>buildCompanyInvoicePacketCore(input,{addPhoto});
