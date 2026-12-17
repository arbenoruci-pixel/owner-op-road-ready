import ui from './pickupWizard.module.css';
import styles from './driverActions.module.css';

// Both actions timestamp the physical event. Only the scan action opens
// the camera. Neither captures an email intent or completes this stop.
export default function HandlingActions({pickup=false,blocked,busy,onHandled,hasDocument=false}){
  const action=pickup?'Loaded':'Unloaded';
  const paper=pickup?'BOL':'POD';
  const scan=!hasDocument && process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false';
  return <div className={styles.handling}>
    {!hasDocument&&<button type="button" className={ui.secondary} disabled={blocked}
      onClick={()=>onHandled(false)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/></svg>
      {action} · Waiting for {paper}
    </button>}
    <button type="button" data-primary-stop-action="" className={ui.primary} disabled={blocked}
      onClick={()=>onHandled(scan)}>
      {scan&&!busy&&<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5m0-4h18M9 8h6m-6 8h6"/></svg>}
      {busy || action+' · '+(hasDocument?'Review':scan?'Scan':'Add')+' '+paper}
    </button>
  </div>;
}
