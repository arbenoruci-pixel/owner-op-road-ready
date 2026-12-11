// Keep the complete page layout while limiting decoded canvas memory to the
// visible page and its closest neighbours. Original PDF bytes stay untouched.
export function createPdfPageWindow({pdf,container,scrollRoot,initialPage=1,onReady,onError,maxCanvases=3,maxPagePixels=3_000_000}) {
  const records=[];
  let active=true,wanted=new Set(),running=false,frame,resizeTimer,observer,notified=false,desiredWidth;
  const width=()=>Math.min(1400,Math.max(800,container.clientWidth*(window.devicePixelRatio||1)));
  const cancelled=error=>error?.name==='RenderingCancelledException'||error?.name==='AbortException';
  function release(record) {
    record.renderTask?.cancel();
    if(record.canvas){record.canvas.width=record.canvas.height=1;record.canvas.remove();record.canvas=null;}
    record.renderedWidth=0;
    record.placeholder.hidden=false;
  }
  async function drain() {
    if(running||!active)return;
    running=true;
    try {
      while(active){
        const targetWidth=desiredWidth;
        const record=[...wanted].find(item=>!item.canvas||item.renderedWidth!==targetWidth);
        if(!record)break;
        release(record);
        const page=await pdf.getPage(record.number);
        if(!active||!wanted.has(record)){page.cleanup();continue;}
        const original=page.getViewport({scale:1});
        const renderWidth=Math.min(targetWidth,Math.sqrt(maxPagePixels*original.width/original.height));
        const viewport=page.getViewport({scale:renderWidth/original.width});
        const canvas=document.createElement('canvas');
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        canvas.setAttribute('role','img');canvas.setAttribute('aria-label',record.label);
        record.canvas=canvas;record.renderedWidth=targetWidth;record.element.append(canvas);
        try {
          record.renderTask=page.render({canvasContext:canvas.getContext('2d'),viewport});
          await record.renderTask.promise;
          if(active&&wanted.has(record)&&record.canvas===canvas){
            record.placeholder.hidden=true;
            if(!notified){notified=true;onReady?.();}
          }
        } catch(error){
          if(active&&wanted.has(record)&&!cancelled(error)){
            release(record);onError?.(error);break;
          }
        } finally {record.renderTask=null;page.cleanup();}
      }
    } catch(error){if(active&&!cancelled(error))onError?.(error);}
    finally {running=false;}
  }
  function update() {
    frame=undefined;
    if(!active||!records.length)return;
    desiredWidth??=width();
    const root=scrollRoot.getBoundingClientRect(),center=(root.top+root.bottom)/2;
    const ranked=records.map(record=>{
      const rect=record.element.getBoundingClientRect();
      return {record,visible:rect.bottom>root.top&&rect.top<root.bottom,
        distance:Math.abs((rect.top+rect.bottom)/2-center)};
    }).sort((a,b)=>Number(b.visible)-Number(a.visible)||a.distance-b.distance);
    wanted=new Set(ranked.slice(0,maxCanvases).map(item=>item.record));
    for(const record of records)if(!wanted.has(record)&&record.canvas)release(record);
    void drain();
  }
  function schedule(){if(active&&frame===undefined)frame=requestAnimationFrame(update);}
  function resize(){clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{desiredWidth=width();schedule();},150);}
  async function prepare() {
    const fragment=document.createDocumentFragment();
    for(let number=1;active&&number<=pdf.numPages;number++){
      const page=await pdf.getPage(number);
      if(!active){page.cleanup();return;}
      const viewport=page.getViewport({scale:1});page.cleanup();
      if(!(viewport.width>0&&viewport.height>0))throw Error('Invalid PDF page');
      const label='Page '+number+' of '+pdf.numPages;
      const element=document.createElement('section'),placeholder=document.createElement('span');
      element.dataset.pdfPage=String(number);element.style.aspectRatio=viewport.width+'/'+viewport.height;
      element.setAttribute('aria-label',label);placeholder.textContent=label;
      element.append(placeholder);fragment.append(element);
      records.push({number,label,element,placeholder,canvas:null,renderedWidth:0,renderTask:null});
      // Page metadata is inexpensive but a large packet must still yield to Close.
      if(number%8===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(!active)return;
    container.append(fragment);
    scrollRoot.addEventListener('scroll',schedule,{passive:true});
    window.addEventListener('resize',resize);
    if(typeof ResizeObserver!=='undefined'){observer=new ResizeObserver(resize);observer.observe(container);}
    const target=records[Math.max(0,Math.min(records.length-1,initialPage-1))];
    if(initialPage>1)target?.element.scrollIntoView({block:'center',behavior:'instant'});
    update();
  }
  const ready=prepare();
  ready.catch(error=>{if(active)onError?.(error);});
  return {ready,destroy(){
    active=false;clearTimeout(resizeTimer);cancelAnimationFrame(frame);observer?.disconnect();
    scrollRoot.removeEventListener('scroll',schedule);window.removeEventListener('resize',resize);
    for(const record of records)release(record);
    container.replaceChildren();wanted.clear();
  }};
}
