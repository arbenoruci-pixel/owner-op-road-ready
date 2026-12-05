const recoveryWaits = {
  offline: 'Telefoni është pa internet. Lidhe dhe kthehu këtu.',
  hidden: 'Kthehu te kjo faqe dhe mbaje të hapur për kontroll.',
  waiting_device: 'Po verifikohet ky telefon. Mbaje faqen të hapur.',
  wrong_device: 'Këto korrigjime kërkojnë telefonin aktiv të logbook-ut. Hapi prej atij telefoni.',
  owner: 'Nuk u verifikua që kjo kopje e logbook-ut i përket llogarisë së hapur. Hape logbook-un me llogarinë e pronarit.',
  storage: 'Kopja e logbook-ut nuk u hap në këtë telefon. Hape RoadReady aty ku e mban logbook-un.',
  handoff: 'Transferimi i logbook-ut në këtë telefon është në proces. Hape statusin e sinkronizimit për të parë ecurinë.',
  records_pending: 'Ky telefon ende po pret të dhënat e logbook-ut. Hape statusin e sinkronizimit. Kur të jenë gati, kthehu te korrigjimet.',
  archive_pending: 'Historiku i ruajtur ende nuk u verifikua. Hape statusin e sinkronizimit dhe kthehu te korrigjimet kur të përfundojë sinkronizimi.',
  journal: 'Të dhënat e ruajtura për transferimin e këtij telefoni nuk përputhen me sesionin aktiv. Hape RoadReady në pajisjen ku e mban logbook-un dhe kontrollo njoftimin e lidhjes.',
  driving: 'Ka vozitje aktive. Kthehu këtu pasi të parkosh dhe ta përfundosh vozitjen në logbook.',
  driver: 'Hape logbook-un, zgjidhe shoferin kryesor dhe hape përsëri këtë faqe.',
  editor: 'Një fushë ose dritare për editim është e hapur. Përfundo editimin dhe provo përsëri.',
  sync: 'Po sinkronizohen të dhënat. Mbaje faqen të hapur.',
  account_conflict: 'Hape statusin e sinkronizimit dhe kontrollo njoftimin e llogarisë përpara se të vazhdosh.',
  locked: 'Logbook-u është i zënë. Nëse e ke RoadReady të hapur në një dritare tjetër, mbylle atë dritare dhe provo përsëri këtu.',
  snapshot: 'Kopja e ruajtur e logbook-ut po ndryshon. Prit të përfundojë ruajtja dhe provo përsëri.',
  changed_request: 'Kërkesa ka ndryshuar. Po kontrollohen korrigjimet që janë ende në pritje.',
  route: 'Hape logbook-un dhe preke “Rregullo ndërprerjet” te Log Check.',
  web_locks: 'Ky shfletues nuk e përkrah ruajtjen e sigurt të korrigjimeve. Përditësoje shfletuesin në telefonin e logbook-ut dhe provo përsëri.',
};
const autoWaits = new Set(['waiting_device','locked','sync','snapshot','changed_request']);
const retryDelays = [2000,5000,10000];

export function confirmedRecoveryFlow({host, page, readBook, check, show, navigate}) {
  let stopped=false, running=false, terminal=false, timer, slowTimer;
  let current=null, bookVersion=0, retries=0, batchCount=0, waitReason=null;
  const conflicts=new Map(), saved=new Set();
  const setTimeout=(fn,ms)=>host.setTimeout(fn,ms);
  const clearTimers=()=>{host.clearTimeout(timer);host.clearTimeout(slowTimer);};
  const getBook=()=>current;
  const apply=event=>{bookVersion++;current=event.detail;};
  const showWait=reason=>{
    waitReason=reason;
    let text=recoveryWaits[reason] || 'Kontrolli nuk përfundoi. Hape logbook-un ose provo përsëri.';
    if(autoWaits.has(reason)) {
      if(retries<retryDelays.length) timer=setTimeout(run,retryDelays[retries++]);
      else text+=' Kontrolli automatik u ndal. Preke “Provo përsëri” kur të jesh gati.';
    }
    show({text,busy:false,reason});
  };

  async function run() {
    if(stopped || running || terminal) return;
    clearTimers();
    running=true;
    waitReason=null;
    show({text:'Po kontrollohen korrigjimet për këtë telefon…',busy:true});
    slowTimer=setTimeout(()=>show({text:'Kontrolli po zgjat. Mund ta mbash faqen të hapur ose të kthehesh te logbook-u.',busy:true,open:true}),15000);
    try {
      const version=bookVersion;
      let book;
      try {book=await readBook();}
      catch {if(!stopped) showWait('storage');return;}
      if(stopped) return;
      if(version!==bookVersion) return showWait('snapshot');
      if(!book) return showWait('storage');
      current=book;
      host.__rrAccountState=getBook;
      const result=await check({applyHere:true});
      if(stopped) return;
      if(result?.deferred) return showWait(result.reason);
      if(result?.status!=='empty') {
        if(!['conflict','applied'].includes(result?.status) || typeof result.jobId!=='string' || !result.jobId)
          throw Error('unverified result');
        if(result.status==='conflict') conflicts.set(result.jobId,result.error);
        else saved.add(result.jobId);
      }
      if(result.more){
        if(result.status==='empty') throw Error('inconsistent result');
        retries=0;
        batchCount++;
        if(batchCount>=8){
          batchCount=0;
          show({text:'Ka edhe kërkesa në pritje. Preke “Provo përsëri” për të vazhduar.',busy:false});
          return;
        }
        show({text:'Po kontrollohet kërkesa tjetër…',busy:true});
        timer=setTimeout(run,250);
        return;
      }
      terminal=true;
      if(!result.deferred && conflicts.size){
        const pending=conflicts.size===1?'1 kërkesë mbeti për kontroll.':conflicts.size+' kërkesa mbetën për kontroll.';
        const completed=saved.size===1?'1 kërkesë u ruajt':saved.size+' kërkesa u ruajtën';
        show({text:completed+' në këtë telefon. '+pending,done:true,review:true});
      } else if(saved.size) {
        show({text:'Korrigjimet u ruajtën në këtë telefon. Po hapet kontrolli i logbook-ut…',done:true,review:true});
        timer=setTimeout(()=>navigate('/#review-log-gaps'),1500);
      } else {
        show({text:'S’ka korrigjime në pritje për këtë telefon.',done:true,review:true});
      }
    } catch {
      if(!stopped) {
        if(host.navigator.onLine===false) showWait('offline');
        else show({text:'Nuk u verifikua rezultati. Provo përsëri për të kontrolluar çka është ruajtur.',busy:false});
      }
    } finally {
      host.clearTimeout(slowTimer);
      running=false;
    }
  }
  const resume=()=>{
    if(['offline','hidden','waiting_device'].includes(waitReason) && host.navigator.onLine && page.visibilityState==='visible') return run();
  };
  host.addEventListener('road-ready-account-apply',apply);
  host.addEventListener('online',resume);
  page.addEventListener('visibilitychange',resume);
  return {
    retry(){if(!running) retries=0;return run();},
    stop(){
      stopped=true;clearTimers();
      host.removeEventListener('road-ready-account-apply',apply);
      host.removeEventListener('online',resume);
      page.removeEventListener('visibilitychange',resume);
      if(host.__rrAccountState===getBook) delete host.__rrAccountState;
    },
  };
}
