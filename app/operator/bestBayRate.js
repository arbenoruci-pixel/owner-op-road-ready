// Best Bay's selectable PDF interleaves the appointment column with freight.
// Bind each value to its own stop. Leave other layouts to the general reader.
import {checkInInstants} from './detentionReminder.js';

const months='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
function stop(rows,side,warnings){
  const [place,date,address,time,...notes]=rows;
  const day=date?.match(/^([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)$/);
  const clock=time?.match(/^([01]?\d|2[0-3]):([0-5]\d) Apt$/i);
  const addr=address?.match(/^\d+\S* .+ ([A-Z]{2}) (\d{5})(?:-\d{4})?$/);
  if(!place||!addr||!clock||!day||!months.includes(day[1]))return null;
  const text=notes.join(' '),pickup=side==='pickup';
  const refs=[...text.matchAll(pickup?/(?:\b|Touch)PU:\s*([\w-]+)/gi:/(?:\b|Touch)DO:\s*([\w-]+)/gi)];
  const out={[side]:address,[side+'Place']:place,[side+'Window']:date+' '+time,
    [side+'Instructions']:text.slice(0,2000)};
  if(refs.length===1)out[pickup?'pu':'del']=refs[0][1];
  else warnings.push('Verify the '+side+' reference.');
  // Do not infer a single zone for states spanning multiple time zones.
  const zone=addr[1]==='MI'&&/^48[0-9]/.test(addr[2])?'America/Detroit':
    /^(NY|NJ|PA|OH|MA|CT|MD|DE|VT|ME|NH|RI|SC|NC|VA|GA|WV|DC)$/.test(addr[1])?'America/New_York':
    /^(IL|WI|MN|IA|MO|AR|LA|MS|AL|OK)$/.test(addr[1])?'America/Chicago':'';
  const two=n=>String(n).padStart(2,'0');
  const wall=day[3]+'-'+two(months.indexOf(day[1])+1)+'-'+two(day[2])+'T'+two(clock[1])+':'+clock[2];
  const times=zone?checkInInstants(wall,zone):[];
  if(times.length===1){out[side+'At']=times[0];out[side+'Tz']=zone;}
  else warnings.push('Verify local '+side+' time and zone.');
  return out;
}
export function bestBayRate(pages){
  const sheets=pages.map(p=>p.observations.find(o=>o.source==='pdf-text-layer')?.lines.map(l=>l.text.trim())||[]);
  const a=sheets[0],all=sheets.flat(),full=all.join(' ');
  if(!a?.includes('Shipment ID')||!a.includes('Rate Confirmation')||!/\bBest Bay Logistics, Inc\./i.test(full))return null;
  const contact=a.slice(0,a.indexOf('Route')).find(s=>/^P: /i.test(s))?.match(/^P: (.+?) \| F:.*?\| E: ([\w.+-]+@bestbaylogistics\.com)$/i);
  if(!contact)return null;
  const ids=sheets.map(s=>s.slice(0,7).filter(t=>/^\d{4,}-\d{3,}$/.test(t)));
  if(ids.some(v=>v.length!==1)||new Set(ids.flat()).size!==1)
    return {invalidDocument:true,warnings:['Check every shipment ID. Select one complete Best Bay rate confirmation.']};
  if(all.filter(v=>/^(Pickup|Delivery)$/i.test(v)).length!==2||all.filter(v=>v==='Route').length!==1||
     all.filter(v=>v==='Total').length!==1||all.some(s=>/\b(?:CAD|MXN)\b/i.test(s)))return null;
  const [route,p,d,items,e,c,rate,total]=['Route','Pickup','Delivery','Items','Equipment','Carrier','Rate','Total'].map(v=>a.indexOf(v));
  if(!(route>=0&&route+1===p&&p<d&&d<items&&items<e&&e<c&&c<rate&&rate<total))return null;
  const warnings=[],pu=stop(a.slice(p+1,d),'pickup',warnings),del=stop(a.slice(d+1,items),'delivery',warnings);
  if(!pu||!del)return null;
  const gross=a[total+1]?.match(/^\$(\d{1,3}(?:,\d{3})*|\d+)\.(\d\d)$/);
  if(!gross||!/^Freight - flat$/i.test(a[rate+1])||a[rate+2]!==a[total+1]||a[total+2]!=='TERMS AND CONDITIONS')return null;
  const between=(start,end)=>{const i=full.indexOf(start),j=full.indexOf(end,i+1);return i>=0&&j>i&&j-i<=2000?full.slice(i,j).trim():'';};
  const out={identifiedRate:true,broker:'Best Bay Logistics, Inc.',brokerPhone:contact[1],brokerEmail:contact[2],
    loadNumber:ids[0][0],gross:a[total+1].slice(1).replace(/,/g,''),...pu,...del,warnings,
    steps:[a.slice(e+1,c).join(' '),a.slice(items+1,e).join(' '),between('The trailer must arrive','Best Bay offers')].filter(Boolean).join('\n').slice(0,2000),
    tracking:between('Should tracking be required','Should Carrier incur charges for layover'),
    layover:between('Should Carrier incur charges for layover','If Carrier incurs charges for detention'),
    detention:between('If Carrier incurs charges for detention','If Carrier misses a delivery'),
    lumper:between('Best Bay does not pay detention','Carrier must verify temperature'),
    podDeadline:between('In order for Carrier to be paid','If there is any conflict')};
  if(!out.tracking||!out.detention||!out.podDeadline)warnings.push('Review Best Bay terms on the original PDF.');
  return out;
}

// Only the centered logo between the shipment header and the Chicago address.
// Any other image location, extra image or missing header still requires OCR.
export function bestBayLogoOnly(lines,coverage){
  if(coverage.nativeQuality!=='usable'||coverage.rasterInspection!=='inspected'||coverage.imageCount!==1||
     coverage.rasterRegions.length!==1||!lines.some(l=>/@bestbaylogistics\.com$/i.test(l.text)))return false;
  const title=lines.find(l=>l.text==='Rate Confirmation')?.box;
  const office=lines.find(l=>/^125 S\. Wacker Drive, Suite 1250, Chicago/i.test(l.text))?.box;
  const b=coverage.rasterRegions[0];
  return !!(title&&office&&b.y>title.y+title.height&&b.y+b.height<office.y&&
    Math.abs(b.x-.353)<.004&&Math.abs(b.y-.074)<.004&&Math.abs(b.width-.294)<.004&&Math.abs(b.height-.059)<.004);
}
