import {PDFDocument,degrees} from 'pdf-lib';

// All coordinates are relative to the visible, rotated CropBox, top-left origin.
// Only the explicitly selected page receives ink; originals are never mutated.
export function signaturePlacement(page,rect){
  const {left,top,width,height}=rect||{};
  if(![left,top,width,height].every(Number.isFinite)||left<0||top<0||width<=0||height<=0||
    left+width>1+1e-8||top+height>1+1e-8)throw Error('Place the signature inside the page.');
  const c=page.getCropBox(),m=page.getMediaBox();
  const x=Math.max(c.x,m.x),y=Math.max(c.y,m.y);
  const w=Math.min(c.x+c.width,m.x+m.width)-x,h=Math.min(c.y+c.height,m.y+m.height)-y;
  if(!(w>0&&h>0))throw Error('Invalid page size.');
  const angle=((page.getRotation().angle%360)+360)%360;
  if(angle===0)return {x:x+left*w,y:y+(1-top-height)*h,width:width*w,height:height*h,angle};
  if(angle===90)return {x:x+(top+height)*w,y:y+left*h,width:width*h,height:height*w,angle};
  if(angle===180)return {x:x+(1-left)*w,y:y+(top+height)*h,width:width*w,height:height*h,angle};
  if(angle===270)return {x:x+(1-top-height)*w,y:y+(1-left)*h,width:width*h,height:height*w,angle};
  throw Error('This page rotation is not supported.');
}

export async function stampRateSignature(file,stamp,{firstPage=0,pageCount}={}){
  if(!file?.size||file.type!=='application/pdf'||!stamp||
    !Number.isInteger(firstPage)||firstPage<0||!Number.isInteger(pageCount)||pageCount<1||
    !Number.isInteger(stamp.page)||stamp.page<1||stamp.page>pageCount||
    typeof stamp.png!=='string'||!stamp.png.startsWith('data:image/png;base64,')||stamp.png.length>500000)
    throw Error('Review the selected signature and RateCon page.');
  const pdf=await PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});
  if(firstPage+pageCount>pdf.getPageCount())throw Error('RateCon pages changed. Review the document again.');
  const page=pdf.getPage(firstPage+stamp.page-1),position=signaturePlacement(page,stamp.rect);
  const image=await pdf.embedPng(stamp.png);
  const {angle,...box}=position;
  page.drawImage(image,{...box,rotate:degrees(angle)});
  return new File([await pdf.save()],file.name,{type:'application/pdf'});
}
