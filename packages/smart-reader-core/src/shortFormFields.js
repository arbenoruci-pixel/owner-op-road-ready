// Some LTL forms print "Deliver to" beside the title. Require a numbered
// short form and its company block in the same read, never a footer mention.
const titlePattern=/^\s*(?:UNIFORM\s+)?STRAIGHT\s+BILL\s+OF\s+LADING\s*[-–—:]\s*SHORT\s+FORM(?:\s*[-–—:]?\s*ORIGINAL\s*[-–—:=]?\s*NOT\s+NEGOTIABL[EO])?(?:(?:\s+|\s*_\s*)DELIVER\s+TO\s*:\s*\S.*)?\s*$/i;
const companyLabel=/^\s*['"‘’“”]?\s*COMPANY\s*:\s*/i;
const top=(line,index)=>line.box?line.box.y<.3:index<25;
const bolPattern=/^\s*['"‘’“”]?\s*(?:BOL|B\/L)\s*(?:NO\.?|NUMBER|#|:|;)\s*[:#]?\s*([A-Z0-9][A-Z0-9./_-]{1,39})\s*$/id;
export function shortFormHeader(lines){
  const title=lines.find((line,index)=>top(line,index)&&titlePattern.test(line.text));
  if(!title)return null;
  const header=lines.filter(top);
  const delivery=/(?:^|[\s_])DELIVER\s+TO\s*:\s*\S/i.test(title.text)?title:header.find(line=>/^\s*DELIVER\s+TO\s*:\s*\S/i.test(line.text));
  const bol=header.find(line=>bolPattern.test(line.text));
  const company=header.find(line=>companyLabel.test(line.text)&&/\p{L}/u.test(line.text.replace(companyLabel,'')));
  return delivery&&bol&&company?{title,bol,company,delivery}:null;
}

const strong=line=>line.confidence==null||line.confidence>=.8;
// Another pass of the same image can lose the company block. For the
// carrier label and the note prompt only, require a strong title and the
// exact same numbered BOL as a complete pass. Never move boxes across reads.
export function matchingShortForm(page,lines){
  if(shortFormHeader(lines))return true;
  const head=lines.filter(top).filter(strong);
  if(!head.some(line=>titlePattern.test(line.text)))return false;
  const ids=head.map(line=>bolPattern.exec(line.text)?.[1]).filter(Boolean);
  if(ids.length!==1)return false;
  const known=new Set(page.observations.map(o=>shortFormHeader(o.lines)?.bol).filter(l=>l&&strong(l)).map(l=>bolPattern.exec(l.text)[1]));
  return known.size===1&&known.has(ids[0]);
}
const inHeader=line=>line.box&&line.box.y<.30;
const sameRow=(a,b)=>Math.abs(a.y+a.height/2-b.y-b.height/2)<=Math.max(a.height,b.height)*.65;
const companyKey=value=>value.toUpperCase().replace(/[,\.]/g,'').replace(/\s+/g,' ').trim();

// Company alone can be a billing party. Require the legal name in the
// "..., Shipper, per:" signature label, corroborated by the company header.
function shipperName(line,company){
  const name=/^\s*\|?\s*(\p{L}[^:]{1,110}?)\s*,(?:\s*,)?\s*SHIPPER\s*,?\s*PER\s*:\s*$/idu.exec(line.text);
  if(!name||/,,/.test(name[1]))return null;
  const printed=company.text.replace(companyLabel,'').replace(/\s*(?:\([A-Z0-9]{2,10}\)\s*)?[-–—]\s*\d+\s*$/i,'');
  const legal=companyKey(name[1]),base=companyKey(printed);
  return legal===base||legal.replace(/ (?:INC|INCORPORATED|LLC|LTD|CORP|CORPORATION)$/,'')===base?name:null;
}

// Use the numbered store in the actual destination block. The title may
// include the corporate billing office, which is not the receiving location.
function storeBlock(lines,line,company){
  if(!inHeader(line)||!company.box||line.box.y<=company.box.y||line.box.x>=company.box.x)return null;
  const store=/^\s*['"‘’“”]?\s*(STORE\s*#?\s*\d+\s+\p{L}[^:]{1,75})\s*$/idu.exec(line.text);
  if(!store)return null;
  const below=lines.filter(other=>other.box&&Math.abs(other.box.x-line.box.x)<.035
    &&other.box.y>line.box.y&&other.box.y-line.box.y<.085&&strong(other));
  const street=below.find(other=>/^\s*\d+\s+\S.+\b(?:AVENUE|AVE|BLVD|DR|DRIVE|HWY|LN|PKWY|RD|ROAD|ST|STREET|WAY)\.?\s*$/i.test(other.text));
  const city=street&&below.find(other=>other.box.y>street.box.y&&/^\s*[A-Z .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?\s*$/i.test(other.text));
  return city?{store,street,city}:null;
}

export function shortFormMatches(page,key,matches){
  if(key==='loadNumber'){
    // Shipment is a shipper's reference here. A separate Load: remains
    // eligible even if another pass read only part of this page's header.
    if(page.observations.some(o=>shortFormHeader(o.lines)))for(let i=matches.length-1;i>=0;i--)
      if(/^\s*SHIPMENT\b/i.test(matches[i].line.text))matches.splice(i,1);
    return;
  }
  for(const observation of page.observations){
    const {lines}=observation,header=shortFormHeader(lines);
    if(!header&&!(key==='carrier'&&matchingShortForm(page,lines)))continue;
    const {title,company,bol,delivery}=header||{};
    const add=(line,match,labels)=>{
      if(!match)return;
      const [start,end]=match.indices[1];
      const extraLabelLines=[...new Set([title,bol,company,...labels])];
      matches.push({observation,line,start,end,extraLabelLines,supportMethod:'short_form_header',
        ...(!extraLabelLines.every(strong)?{issue:'label_needs_review'}:{})});
    };
    if(key==='bolNumber'){
      // Retain a numbered label even when OCR reads the colon as a
      // semicolon, so disagreement with another pass remains visible.
      if(!matches.some(m=>m.observation===observation&&m.line===bol))
        add(bol,bolPattern.exec(bol.text),[delivery]);
    }else if(key==='shipmentNumber'){
      for(const line of lines.filter(top))add(line,/^\s*SHIPMENT\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?\s*([A-Z0-9][A-Z0-9./_-]{1,39})\s*$/id.exec(line.text),[line]);
    }else if(key==='shipper'){
      // An isolated "from the" is a fragment of the non-recourse terms.
      for(let i=matches.length-1;i>=0;i--)if(matches[i].observation===observation&&/^\s*from\s+the\s*$/i.test(matches[i].line.text))matches.splice(i,1);
      for(const line of lines)add(line,shipperName(line,company),[line]);
    }else if(key==='consignee'){
      for(let i=matches.length-1;i>=0;i--)if(matches[i].observation===observation&&/^\s*consignee\s+under\s+\d+\s+C\.?F\.?R\.?\b/i.test(matches[i].line.text))matches.splice(i,1);
      for(const line of lines){
        const block=storeBlock(lines,line,company);
        if(block)add(line,block.store,[delivery,block.street,block.city]);
      }
    }else if(key==='carrier'){
      for(const match of matches){
        if(match.observation!==observation||!inHeader(match.line))continue;
        const name=/^\s*CARRIER\s*:\s*[:;]?\s*OTHER\s*\/\s*(\p{L}[^:|/]{1,85}?)\s*$/idu.exec(match.line.text);
        if(name){[match.start,match.end]=name.indices[1];match.extraLabelLines=[match.line];}
      }
    }else if(key==='trailerNumber'&&company.box&&!lines.some(line=>/\b(?:VESSEL|OCEAN FREIGHT|PORT OF (?:LOADING|DISCHARGE))\b/i.test(line.text))){
      // Short numeric truck equipment identifiers only. Never substitute
      // marine container codes or load references for the trailer number.
      for(const line of lines)if(inHeader(line)&&sameRow(line.box,company.box)&&line.box.x<company.box.x)
        add(line,/^\s*CONTAINER\s*:\s*(\d{2,7})\s*$/id.exec(line.text),[line]);
    }else if(key==='documentDate'&&company.box&&bol.box){
      // Only the date directly above Company in the numbered BOL row.
      // Delivery handwriting and the lower DATE RECEIVED are unrelated.
      for(const line of lines)if(inHeader(line)&&sameRow(line.box,bol.box)&&Math.abs(line.box.x-company.box.x)<.025
        &&line.box.y<company.box.y&&company.box.y-line.box.y<.045&&line.box.x+line.box.width<=bol.box.x)
        add(line,/^\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})\s*$/d.exec(line.text),[]);
    }
  }
}
