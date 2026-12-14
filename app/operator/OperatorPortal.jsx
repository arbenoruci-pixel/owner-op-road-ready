'use client';

import {realLoadHistory} from './loadIdentity.js';
import {enableReadingZoom} from './readingZoom.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { allRows, appointment, loadFields, loadOriginal, operatorClient, rows, usd } from './portalData.js';
import { PortalSession, usePortalClient } from './PortalSession.jsx';
import DriverLoadAlerts from './DriverLoadAlerts.jsx';
import DriverNotices from './DriverNotices.jsx';
import Step3Workspace from './Step3Workspace.jsx';
import workspaceStyles from './step3.module.css';
import { rememberPodInvoice, takePodInvoice } from './podLoginIntent.js';
import {noticeDestination,noticeFromUrl,rememberNoticeForEmail,takeNoticeForEmail} from './noticeLaunch.js';
import { detentionFromUrl, forgetDriverPhoneAlerts, rememberDetentionForEmail, restoreDetentionForEmail } from './loadAlerts.js';
import { activityDays, formatDay as dateOnly, paymentRecorded, recordedRevenue } from './financials.js';
import styles from './operator.module.css';
import {officeLocation} from './officeLocation.js';
import RateconDriverTest from './RateconDriverTest.jsx';
import {operatorOfflineStore,readStoredOperatorIdentity} from './operatorOfflineData.js';
import {operatorAuthReturn,readDeadline,isReadConnectionFailure,isAccessDenied} from './operatorRead.js';
import {watchOperatorOfflineShell} from './operatorOfflineShell.js';
import OperatorLocalWorkspace from './OperatorLocalWorkspace.jsx';
import {chooseOperatorWorkspace} from './operatorWorkspaceSelection.js';

const deferredLoading=()=> <p role="status">Opening…</p>;
const CompanyOffice=dynamic(()=>import('./CompanyOffice.jsx'),{loading:deferredLoading});
const CompanyActivation=dynamic(()=>import('./CompanyActivation.jsx'),{loading:deferredLoading});
const DriverPay=dynamic(()=>import('./DriverPay.jsx'),{loading:deferredLoading});
const OwnPay=dynamic(()=>import('./OwnPay.jsx'),{loading:deferredLoading});
const OperatorWallet=dynamic(()=>import('./OperatorWallet.jsx'),{loading:deferredLoading});
const WalletProof=dynamic(()=>import('./OperatorWallet.jsx').then(module=>module.WalletProof),{loading:deferredLoading});
const OwnerEarnings=dynamic(()=>import('./OwnerEarnings.jsx'),{loading:deferredLoading});
const LegacyHistory=dynamic(()=>import('./LegacyHistory.jsx'),{loading:deferredLoading});
const DriverTools=dynamic(()=>import('./DriverTools.jsx'),{loading:deferredLoading});

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const labels = {
  staging: 'Pending dispatch review',
  assigned: 'Assigned',
  picked_up: 'Picked up',
  delivered: 'Delivered',
  closed: 'Closed',
  cancelled: 'Cancelled',
  issued: 'Issued',
  paid: 'Paid',
  draft: 'Draft',
};
const docLabels = {
  ratecon: 'Rate confirmation',
  pod: 'Proof of delivery',
  bol: 'Bill of lading',
  invoice: 'Invoice',
  supporting: 'Supporting document',
};

function Login({ carrier = false, client, onActivation, passwordEntry=false }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [withPassword, setWithPassword] = useState(carrier||passwordEntry);
  const [linkRequested, setLinkRequested] = useState(false);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const auth = (client || operatorClient()).auth;
      if (!withPassword && linkRequested && code) {
        const { error } = await auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
        if (error) throw error;
        return;
      }
      const { error } = withPassword
        ? await auth.signInWithPassword({ email: email.trim(), password })
        : await auth.signInWithOtp({
            email: email.trim(),
            options: { shouldCreateUser: false, emailRedirectTo: window.location.origin + (carrier ? '/operator/carrier' : '/operator') },
          });
      if (error) throw error;
      if (!withPassword) {
        if (!carrier) {
          rememberPodInvoice(email);
          rememberNoticeForEmail(email);
          rememberDetentionForEmail(email);
        }
        setLinkRequested(true);
        setMessage(
          'If this email is registered with dispatch, open the sign-in link in this browser. If the email includes a code, enter it below.'
        );
      }
    } catch {
      setMessage(
        !withPassword && code
          ? 'The code could not be verified. Try again.'
          : withPassword
            ? 'Sign-in failed. Check your email and password.'
            : 'Could not send a sign-in link. Check the address registered with dispatch and try again.'
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.signin}>
      <div className={styles.cover}>
        <h1>{carrier ? 'Carrier workspace' : 'My loads & pay'}</h1>
      </div>
      <form className={styles.form} onSubmit={submit} data-operator-update-pending={Boolean(busy || linkRequested || email || password || code)}>
        <label>
          {carrier ? 'Carrier email' : 'Operator email'}
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setCode('');
              setLinkRequested(false);
              setMessage('');
            }}
          />
        </label>
        {withPassword && (
          <label>
            Password
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {!withPassword && linkRequested && (
          <label>
            Email code (if provided)
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={10}
            />
          </label>
        )}
        <button type="submit" className={styles.primary} disabled={busy}>
          {busy
            ? 'Please wait…'
            : withPassword
              ? 'Sign in'
              : code && linkRequested
                ? 'Verify email code'
                : linkRequested
                  ? 'Resend sign-in link'
                  : 'Email me a sign-in link'}
        </button>
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            setWithPassword(!withPassword);
            setMessage('');
            setPassword('');
            setCode('');
          }}
        >
          {withPassword ? 'Use a sign-in link' : 'Use my password'}
        </button>
        {message && <p role="status">{message}</p>}
        <button type="button" className={styles.link} disabled={busy} onClick={()=>{setPassword('');setCode('');setMessage('');onActivation?.();}}>I have an activation code</button>
      </form>
    </section>
  );
}

function Pair({ name, value }) {
  return (
    <div className={styles.pair}>
      <dt>{name}</dt>
      <dd style={typeof value === "string" && /^\$/.test(value) ? {whiteSpace:"nowrap",flexShrink:0} : undefined}>{value}</dd>
    </div>
  );
}

function Original({ doc }) {
  const client = usePortalClient();
  const [file, setFile] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (file) URL.revokeObjectURL(file.url);
    },
    [file]
  );
  async function open() {
    setPending(true);
    setError('');
    try {
      const blob = await loadOriginal(client, doc);
      if (active.current) setFile({ url: URL.createObjectURL(blob), type: blob.type });
    } catch (err) {
      if (active.current) setError(err.message);
    } finally {
      if (active.current) setPending(false);
    }
  }
  return (
    <div className={styles.document}>
      <button type="button" className={styles.link} onClick={open} disabled={pending || Boolean(file)}>
        {pending
          ? 'Opening…'
          : (docLabels[doc.kind] || 'Document') +
            (doc.kind === 'ratecon' && !doc.is_current ? ' · Previous revision ' + doc.revision : '')}
      </button>
      {file && (
        <div>
          <p>
            {file.type === 'application/pdf' && (
              <a href={file.url} target="_blank" rel="noreferrer">
                View PDF
              </a>
            )}{' '}
            <a href={file.url} download={doc.file_name}>
              Download {doc.file_name}
            </a>{' '}
            <button className={styles.link} type="button" onClick={() => setFile(null)}>
              Close
            </button>
          </p>
          {file.type.startsWith('image/') && (
            <img className={styles.photo} alt={doc.file_name} src={file.url} />
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function Documents({ loadId, refresh }) {
  const client = usePortalClient();
  const [docs, setDocs] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setError(false);
    rows(
      client
        .from('rr_lease_documents')
        .select(
          'id,kind,file_name,storage_path,storage_backend,byte_size,mime_type,chunk_count,is_ready,sha256,revision,is_current'
        )
        .eq('load_id', loadId)
        .eq('is_ready', true)
        .order('is_current', { ascending: false })
        .order('created_at', { ascending: false })
    )
      .then((result) => {
        if (active) setDocs(result);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [client, loadId, refresh]);
  if (error) return <p role="alert">Could not load documents. Tap Refresh to try again.</p>;
  if (docs === null) return <p role="status">Loading documents…</p>;
  return (
    <div>
      <h4>Original documents</h4>
      {docs.length ? (
        docs.map((d) => <Original key={d.id + d.sha256} doc={d} />)
      ) : (
        <p>No documents available yet.</p>
      )}
    </div>
  );
}

function Stop({ label, address, at, zone, reference }) {
  return (
    <section className={styles.stop}>
      <h4>{label}</h4>
      <strong>{appointment(at, zone) || 'Appointment pending'}</strong>
      {address?.trim() && <a className={styles.address} href={"https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(address.trim())} target="_blank" rel="noreferrer">{address}<small style={{display:"block"}}>Open in Google Maps</small></a>}
      {reference && (
        <div>
          {label} # <b>{reference}</b>
        </div>
      )}
    </section>
  );
}

function LoadCard({ load, refresh, owner = false }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className={styles.card} onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>
        <span>
          <strong>Load {load.load_number}</strong>
          <small>{load.broker_name}</small>
        </span>
        <span>{labels[load.status] || load.status}</span>
      </summary>
      {opened && (
        <div className={styles.detail}>
          <div className={styles.stops}>
            <Stop
              label="Pickup"
              address={load.pickup_address}
              at={load.pickup_at}
              zone={load.pickup_timezone}
              reference={load.pickup_number}
            />
            <Stop
              label="Delivery"
              address={load.delivery_address}
              at={load.delivery_at}
              zone={load.delivery_timezone}
              reference={load.delivery_number}
            />
          </div>
          {load.reefer_instructions && (
            <section className={styles.reefer}>
              <h4>Reefer instructions</h4>
              <div>{load.reefer_instructions}</div>
            </section>
          )}
          {load.steps?.length > 0 && (
            <section>
              <h4>What to do</h4>
              <ol className={styles.steps}>
                {load.steps.map((step, i) => (
                  <li key={i}>
                    <strong>{step.title}</strong>
                    {step.detail && <div>{step.detail}</div>}
                  </li>
                ))}
              </ol>
            </section>
          )}
          <dl>
            <Pair name="Load revenue" value={usd(load.gross_cents)} />
            {!owner && <>
              <Pair name="Narta share" value={usd(load.carrier_share_cents)} />
              <Pair name="Operator share before expenses" value={usd(load.operator_share_cents)} />
            </>}
          </dl>
          {load.actual_delivery_date && (
            <dl>
              <Pair name="Delivered" value={dateOnly(load.actual_delivery_date)} />
              {!owner && load.payment_deadline && (
                <Pair name="Payment due by" value={dateOnly(load.payment_deadline)} />
              )}
            </dl>
          )}
          {!owner && <RateconDriverTest load={load} refresh={refresh} />}
          <Documents loadId={load.id} refresh={refresh} />
        </div>
      )}
    </details>
  );
}

function StatementDocuments({ loadId, refresh }) {
  const [open, setOpen] = useState(false);
  return <details className={styles.noPrint} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>View load documents</summary>
    {open && <Documents loadId={loadId} refresh={refresh} />}
  </details>;
}

function WeekDetail({ statement, operator, refresh }) {
  const client = usePortalClient();
  const printArea = useRef(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setError(false);
    const loadQuery = () =>
      client
        .from('rr_lease_loads')
        .select('id,load_number,broker_name,actual_delivery_date,gross_cents,carrier_share_cents,operator_share_cents')
        .eq('operator_id', statement.operator_id)
        .eq('settlement_id', statement.id)
        .order('id');
    const adjustmentQuery = () =>
      client
        .from('rr_lease_adjustments')
        .select('id,kind,description,amount_cents,paid_by,settlement_effect_cents,evidence_reference,wallet_document_id')
        .eq('operator_id', statement.operator_id)
        .eq('settlement_id', statement.id)
        .order('id');
    const totals = rows(
      client
        .from('rr_lease_settlement_totals')
        .select(
          'gross_cents,carrier_share_cents,operator_share_cents,estimated_net_cents,net_cents,costs_reviewed'
        )
        .eq('settlement_id', statement.id)
    );
    const reviews = rows(
      client.from('rr_lease_cost_reviews').select('kind,outcome,evidence_reference').eq('settlement_id', statement.id)
    );
    Promise.all([allRows(loadQuery), allRows(adjustmentQuery), totals, reviews])
      .then(([loads, adjustments, summary, checks]) => {
        if (summary.length !== 1) throw new Error('Settlement totals unavailable.');
        if (active) setResult({ loads, adjustments, summary: summary[0], checks });
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [client, statement.id, statement.operator_id, refresh]);
  if (error) return <p role="alert">Could not load the statement. Tap Refresh to try again.</p>;
  if (!result) return <p role="status">Loading statement…</p>;
  const { loads, adjustments, summary, checks } = result;
  const gross = recordedRevenue(loads);
  const confirmed = statement.status !== 'draft' && summary.costs_reviewed && Number.isSafeInteger(summary.net_cents);
  const paid = paymentRecorded(statement, summary.net_cents);
  const ownExpenses = adjustments.filter((a) => a.paid_by === 'operator');
  const cashEntries = adjustments.filter((a) => a.paid_by === 'carrier');
  function print() {
    const target = printArea.current;
    if (!target) return;
    document.querySelectorAll('[data-print-statement]').forEach((item) => item.removeAttribute('data-print-statement'));
    target.setAttribute('data-print-statement', '');
    window.addEventListener('afterprint', () => target.removeAttribute('data-print-statement'), { once: true });
    window.print();
  }
  return (
    <section ref={printArea} className={styles.detail} aria-label="Settlement breakdown">
      <header className={styles.statementHead}>
        <div>
          <small className={styles.meta}>{operator.company_name} · {operator.driver_name}</small>
          <h3>{paid ? 'Payment statement' : statement.status === 'draft' ? 'Draft settlement' : 'Settlement statement'}</h3>
          <p>Week of {dateOnly(statement.week_start)}</p>
        </div>
        <button type="button" onClick={print}>Print / Save PDF</button>
      </header>
      <dl>
        <Pair name="Completed loads" value={loads.length} />
        <Pair name="Gross revenue" value={usd(gross)} />
        <Pair name="Narta share" value={usd(gross === null ? null : summary.carrier_share_cents)} />
        <Pair name="Operator share before expenses" value={usd(gross === null ? null : summary.operator_share_cents)} />
      </dl>
      <div className={styles.dailyLoads}>
        {activityDays(loads).map((day) => <section key={day.date}>
          <h4>{day.date ? dateOnly(day.date) : 'Delivery date pending'}</h4>
          {day.loads.map((load) => <div key={load.id} className={styles.loadLine}>
            <b>Load {load.load_number}</b><span>{load.broker_name}</span>
            <dl>
              <Pair name="Gross" value={usd(load.gross_cents)} />
              <Pair name="Operator share" value={usd(load.operator_share_cents)} />
            </dl>
            <StatementDocuments loadId={load.id} refresh={refresh} />
          </div>)}
        </section>)}
      </div>
      <h4>Expenses &amp; credits</h4>
      <dl>
        {['insurance', 'fuel', 'eld'].map((k) => {
          const review = checks.find((c) => c.kind === k);
          const amount = cashEntries
            .filter((a) => a.kind === k)
            .reduce((sum, a) => sum + a.settlement_effect_cents, 0);
          return (
            <Pair
              key={k}
              name={k === 'eld' ? 'ELD' : k === 'fuel' ? 'Fuel' : 'Insurance'}
              value={
                review?.outcome === 'deferred'
                  ? usd(amount) + ' recorded · Deferred: ' + review.evidence_reference
                  : review
                    ? usd(amount)
                    : 'Pending verification'
              }
            />
          );
        })}
      </dl>
      {cashEntries.length > 0 && (
        <section>
          <h4>Settlement entries</h4>
          <div>
            {cashEntries.map((a) => (
              <div key={a.id} className={styles.entry}>
                <dl><Pair name={a.description} value={usd(a.settlement_effect_cents)} /></dl>
                <small className={styles.meta}>{a.evidence_reference}</small>
                {a.wallet_document_id && <div className={styles.noPrint}><WalletProof documentId={a.wallet_document_id} operatorId={operator.id} /></div>}
              </div>
            ))}
          </div>
        </section>
      )}
      {ownExpenses.length > 0 && (
        <section>
          <h4>Expenses paid directly by operator</h4>
          <div>
            {ownExpenses.map((a) => (
              <div key={a.id} className={styles.entry}>
                <dl><Pair name={a.description} value={usd(a.amount_cents)} /></dl>
                <small className={styles.meta}>{a.evidence_reference} · $0 deducted</small>
                {a.wallet_document_id && <div className={styles.noPrint}><WalletProof documentId={a.wallet_document_id} operatorId={operator.id} /></div>}
              </div>
            ))}
          </div>
        </section>
      )}
      <dl>
        <Pair
          name={confirmed ? 'Net settlement' : 'Estimated net'}
          value={usd(gross === null ? null : confirmed ? summary.net_cents : summary.estimated_net_cents)}
        />
        <Pair name="Pay date" value={dateOnly(statement.expected_pay_date)} />
        {paid && <>
          <Pair name="Amount paid" value={usd(statement.payment_amount_cents)} />
          <Pair name="Payment date" value={dateOnly(statement.paid_at)} />
          <Pair name="Payment reference" value={statement.payment_reference} />
        </>}
      </dl>
    </section>
  );
}

function Week({ statement, operator, refresh }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className={styles.card} onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>
        <strong>Week of {dateOnly(statement.week_start)}</strong>
        <span>{statement.status === 'paid' && !paymentRecorded(statement, statement.payment_amount_cents) ? 'Payment details pending' : labels[statement.status] || statement.status}</span>
      </summary>
      {opened && <WeekDetail statement={statement} operator={operator} refresh={refresh} />}
    </details>
  );
}

function Workspace({ operator, userId }) {
  const client = usePortalClient();
  const owner = operator.workspace_kind === 'carrier';
  const [selectedTab, setTab] = useState('loads');
  const [recordsOpen, setRecordsOpen] = useState(false);
  const choseTab = useRef(false);
  const [access, setAccess] = useState(null);
  const [accessCheck, setAccessCheck] = useState(0);
  const ownWorkspace = owner && operator.carrier_user_id === userId;
  const pilot = ownWorkspace && access?.client === client && access.userId === userId &&
    access.operatorId === operator.id && access.check === accessCheck;
  const tab = selectedTab === 'tools' && !pilot ? 'loads' : selectedTab;
  useEffect(() => {
    if (!ownWorkspace) return;
    let active = true;
    async function checkAccess() {
      try {
        const { data, error } = await client.rpc('rr_driver_tools_enabled', { p_operator_id: operator.id });
        if (active && !error && data === true) {
          setAccess({ client, userId, operatorId: operator.id, check: accessCheck });
          if (!choseTab.current && window.location.hash === '#tools') {
            choseTab.current = true;
            setTab('tools');
          }
        }
      } catch {
        // The existing portal remains available if the pilot check cannot be completed.
      }
    }
    checkAccess();
    return () => { active = false; };
  }, [client, userId, operator.id, ownWorkspace, accessCheck]);
  const [toolsQuarter, setToolsQuarter] = useState(null);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const pageSize = 12;
  const listTab = tab === 'loads' || tab === 'history' || (tab === 'pay' && recordsOpen && !owner);
  const headings = { loads: 'Active loads', history: 'Load history', pay: owner ? 'Income & expenses' : 'Weekly settlements', wallet: pilot ? 'Road document checklist' : 'Digital wallet', tools: 'Quarterly records' };
  useEffect(() => {
    function check() {
      if (document.visibilityState === 'visible') setRefresh((v) => v + 1);
    }
    const timer = window.setInterval(check, 60000);
    window.addEventListener('online', check);
    window.addEventListener('rr-driver-load-assigned',check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', check);
      window.removeEventListener('rr-driver-load-assigned',check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setError(false);
    if (!listTab) return;
    let query;
    if (tab === 'pay') {
      query = client.from('rr_lease_settlements')
        .select('id,operator_id,week_start,status,paid_at,expected_pay_date,payment_reference,payment_amount_cents', { count: 'exact' })
        .order('week_start', { ascending: false });
    } else {
      query = client.from('rr_lease_loads').select(loadFields, { count: 'exact' });
      query = tab === 'history'
        ? realLoadHistory(query.in('status', ['delivered', 'closed', 'cancelled']))
            .order('actual_delivery_date', { ascending: false, nullsFirst: false })
        : query.in('status', ['staging', 'assigned', 'picked_up']);
      query = query.order('updated_at', { ascending: false });
    }
    query
      .eq('operator_id', operator.id)
      .order('id')
      .range(page * pageSize, (page + 1) * pageSize - 1)
      .then(
        ({ data: records, count, error: failure }) => {
          if (!active) return;
          if (failure) {
            setError(true);
            return;
          }
          if (page && !records?.length) {
            setPage(0);
            return;
          }
          setData({ tab, page, records: records || [], count: count || 0 });
        },
        () => {
          if (active) setError(true);
        }
      );
    return () => {
      active = false;
    };
  }, [client, listTab, operator.id, tab, page, refresh]);
  const displayed = listTab && data?.tab === tab && data?.page === page ? data : null;
  function switchTo(nextTab) {
    choseTab.current = true;
    if (pilot && nextTab !== 'tools' && window.location.hash === '#tools')
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    setPage(0);
    setToolsQuarter(null);
    setRecordsOpen(false);
    setTab(nextTab);
  }
  function refreshWorkspace() {
    setRefresh((v) => v + 1);
    if (ownWorkspace) setAccessCheck((v) => v + 1);
  }
  function reviewQuarter(quarter) {
    switchTo('tools');
    setToolsQuarter(quarter);
  }
  const records = <>
    <div className={styles.sectionHeading}>
      <h2>
        {headings[tab]}
        {displayed && ' (' + displayed.count + ')'}
      </h2>
      <button type="button" className={styles.link} onClick={refreshWorkspace}>
        Refresh
      </button>
    </div>
    {tab === 'pay' && owner && <OwnerEarnings operatorId={operator.id} refresh={refresh} onReviewQuarter={pilot ? reviewQuarter : undefined} />}
    {listTab && error ? (
      <p role="alert">Could not refresh your records. Tap Refresh to try again.</p>
    ) : listTab && !displayed ? (
      <p role="status">Loading…</p>
    ) : null}
    <div className={styles.list}>
      {displayed?.records.map((record) =>
        tab !== 'pay' ? (
          <LoadCard key={record.id} load={record} owner={owner} refresh={refresh} />
        ) : (
          <Week key={record.id} statement={record} operator={operator} refresh={refresh} />
        )
      )}
    </div>
    {displayed?.count === 0 && (
      <p className={styles.empty}>
        {tab === 'loads'
          ? 'Your assigned loads will appear here.'
          : tab === 'history' ? 'Completed and cancelled loads will appear here.' : 'Your weekly statements will appear here.'}
      </p>
    )}
    {displayed && displayed.count > pageSize && (
      <div className={styles.pager}>
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>
          Previous
        </button>
        <span>
          Page {page + 1} of {Math.ceil(displayed.count / pageSize)}
        </span>
        <button
          type="button"
          disabled={(page + 1) * pageSize >= displayed.count}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
      </div>
    )}
  </>;
  return (
    <section>
      <div className={styles.hero}>
        <div className={styles.wrap}>
          <p>{operator.driver_name}</p>
          <h1>{operator.company_name}</h1>
          {!owner && operator.pay_weekday && <p>Weekly payday · {weekdays[operator.pay_weekday - 1]}</p>}
        </div>
      </div>
      <div className={styles.wrap}>
        <nav className={pilot ? styles.tabs + ' ' + styles.pilotTabs : styles.tabs} aria-label="Operator workspace">
          {Object.entries({ loads: 'Loads', history: 'History', pay: 'Pay', ...(pilot ? { wallet: 'Road docs', tools: 'Tools' } : { wallet: 'Wallet' }) }).map(([key, name]) => (
            <button key={key} type="button" aria-pressed={tab === key} onClick={() => switchTo(key)}>{name}</button>
          ))}
        </nav>
        {ownWorkspace && <DriverNotices key={operator.id} operatorId={operator.id} publish hideWhenEmpty={tab==='pay'}/>}
        {tab === 'pay' ? <>
          <div className={workspaceStyles.shell + ' ' + styles.carrierPay} data-theme="light">
            {ownWorkspace ? <OwnPay key={operator.id} operator={operator} viewerId={userId} refresh={refresh}/> :
              <DriverPay key={operator.id} operator={operator} viewerId={userId} refresh={refresh}
                driverPreview={operator.driver_user_id !== userId}/>}
          </div>
          <details className={styles.card} open={recordsOpen} onToggle={e => setRecordsOpen(e.currentTarget.open)}>
            <summary>{owner ? 'Income & expense records' : 'Statement records'}</summary>
            {recordsOpen && records}
          </details>
        </> : records}
        {tab === 'wallet' && <OperatorWallet operatorId={operator.id} refresh={refresh} pilot={pilot} />}
        {pilot && tab === 'tools' && <DriverTools key={operator.id} operatorId={operator.id} owner={owner} refresh={refresh} initialQuarter={toolsQuarter} />}
        {owner && tab === 'history' && <LegacyHistory operatorId={operator.id} refresh={refresh} />}
      </div>
    </section>
  );
}

function clearNoticeLink(target) {
  if (!target) return;
  const url = new URL(window.location.href);
  const linked = noticeFromUrl(url);
  if (linked?.noticeId !== target.noticeId || linked.operatorId !== target.operatorId) return;
  url.searchParams.delete('notice');
  url.searchParams.delete('noticeOperator');
  window.history.replaceState(window.history.state, '', url);
}

function OpeningWorkspace() {
  return <p className={styles.opening} role="status">Opening your workspace…</p>;
}

function revokeSavedUser(userId) {
  if(!userId)return;
  // The store blocks this account in memory before attempting durable storage.
  // A storage failure must never prevent the current view from being cleared.
  try{operatorOfflineStore.revokeUser(userId);}catch{}
}

function Membership({ session, carrierEntry, returningFromEmail, onSignOut, onReconnect }) {
  const client = usePortalClient();
  const [operators, setOperators] = useState(null);
  const [officeEntry] = useState(() => carrierEntry || (typeof window !== 'undefined' && officeLocation(window.location.search)));
  const [selected, setSelected] = useState('');
  const [openNotice, setOpenNotice] = useState(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [savedMembership,setSavedMembership]=useState(null);
  const [savedChecked,setSavedChecked]=useState(false);
  const [showSaved,setShowSaved]=useState(false);
  const [checking,setChecking]=useState(false);
  const [offlineStatus,setOfflineStatus]=useState(null);
  const accessRevision=useRef(0);
  const savedAllowed=!carrierEntry && typeof window!=='undefined' && !operatorAuthReturn(window.location.href);
  useEffect(()=>{
    if(!savedAllowed)return;
    let active=true;const revision=accessRevision.current;
    Promise.all([operatorOfflineStore.readMembership(session.user.id),operatorOfflineStore.readWorkspacePreferences(session.user.id)]).then(([value,preferences])=>{
      if(active&&revision===accessRevision.current&&value?.operators.length){setSavedMembership(value);setSelected(id=>chooseOperatorWorkspace(value,{requestedId:id,...preferences,preferSaved:true}));if(navigator.onLine===false||session.offlineOnly)setShowSaved(true);}
    }).catch(()=>{}).finally(()=>{if(active)setSavedChecked(true);});
    return()=>{active=false;};
  },[session.user.id,savedAllowed]);
  useEffect(()=>{
    if(!savedAllowed || (!operators?.length&&!savedMembership?.operators.length))return;
    const watcher=watchOperatorOfflineShell({build:process.env.NEXT_PUBLIC_OWNER_OP_APP_BUILD,onStatus:setOfflineStatus});
    return()=>watcher.stop();
  },[savedAllowed,session.user.id,Boolean(operators?.length||savedMembership?.operators.length)]);
  useEffect(()=>{
    const reconnect=()=>{if(document.visibilityState!=='hidden')setRetry(value=>value+1);};
    window.addEventListener('online',reconnect);
    return()=>window.removeEventListener('online',reconnect);
  },[]);
  useEffect(() => {
    let active = true;
    async function resolve() {
      setError(false);
      if(session.offlineOnly || navigator.onLine===false){setShowSaved(true);setChecking(false);return;}
      if (officeEntry) return;
      setChecking(true);
      const result=await readDeadline(client.rpc('rr_lease_open_driver_workspace'));
      if(result.error)throw Object.assign(new Error(result.error.message||'Could not verify workspace access'),result.error,{status:result.status});
      const memberships = result.data||[];
      const list = memberships.filter(o => o.carrier_user_id === session.user.id || o.driver_user_id === session.user.id);
      if (active) {
        accessRevision.current++;
        setChecking(false);
        if(savedAllowed){
          if(list.length){
            const membership={userId:session.user.id,email:session.user.email||'',operators:list,verifiedAt:Date.now()};
            setSavedMembership(membership);
            void operatorOfflineStore.saveMembership(session.user.id,list,{email:session.user.email}).catch(()=>{});
          }else{revokeSavedUser(session.user.id);setSavedMembership(null);}
        }
        setShowSaved(false);
        const own = list.find((o) => o.workspace_kind === 'carrier' && o.carrier_user_id === session.user.id);
        if (own && returningFromEmail) {
          const url = new URL(window.location.href);
          const loadId = takePodInvoice(session.user.email);
          if (loadId && !url.searchParams.has('podInvoice')) {
            url.searchParams.set('podInvoice', loadId);
            window.history.replaceState(window.history.state, '', url);
          }
        }
        const url = new URL(window.location.href);
        if (!carrierEntry && returningFromEmail) restoreDetentionForEmail(session.user.email,url);
        const detention = !carrierEntry && detentionFromUrl(url);
        const assigned = detention && list.find(o => o.id === detention.operatorId &&
          (o.workspace_kind === 'carrier' ? o.carrier_user_id : o.driver_user_id) === session.user.id);
        const pending = !carrierEntry && takeNoticeForEmail(session.user.email);
        const link = !carrierEntry && (noticeFromUrl(url) || (!url.searchParams.has('podInvoice') && pending));
        const target = link && list.find(o => o.id === link.operatorId);
        if (target) setOpenNotice(link);
        setOperators(list);
        setSelected((id) => (list.some((o) => o.id === id) ? id : assigned?.id || target?.id || own?.id || list[0]?.id || ''));
      }
    }
    resolve().catch(cause => {
      if (!active)return;
      setChecking(false);
      if(isAccessDenied(cause)){accessRevision.current++;revokeSavedUser(session.user.id);setSavedMembership(null);setShowSaved(false);setOperators(null);}
      else if(isReadConnectionFailure(cause))setShowSaved(true);
      setError(true);
    });
    return () => {
      active = false;
    };
  }, [client, officeEntry, carrierEntry, returningFromEmail, session.user.id, session.user.email, session.offlineOnly, retry, savedAllowed]);
  useEffect(()=>{
    if(!savedAllowed || !(operators||savedMembership?.operators)?.some(operator=>operator.id===selected))return;
    // Retain the verified workspace choice for a cold launch without a network.
    // The store waits for this membership grant and rejects a revoked account.
    void operatorOfflineStore.saveWorkspaceSelection({userId:session.user.id,operatorId:selected}).catch(()=>{});
  },[savedAllowed,showSaved,operators,savedMembership,selected,session.user.id]);
  useEffect(() => {
    if (carrierEntry || !operators?.length) return;
    const isAccessible = target => target && operators.some(o => o.id === target.operatorId);
    function onMessage(event) {
      if (event.data?.type !== 'RR_DRIVER_NOTICE_OPEN') return;
      const target = noticeDestination(event.data.noticeId, event.data.operatorId);
      if (!isAccessible(target)) return;
      const url = new URL(window.location.href);
      url.searchParams.set('notice', target.noticeId);
      url.searchParams.set('noticeOperator', target.operatorId);
      window.history.replaceState(window.history.state, '', url);
      setOpenNotice(target);
      event.ports?.[0]?.postMessage({handled:true});
    }
    function onHistory() {
      const target = noticeFromUrl(new URL(window.location.href));
      setOpenNotice(isAccessible(target) ? target : null);
    }
    navigator.serviceWorker?.addEventListener('message', onMessage);
    window.addEventListener('popstate', onHistory);
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onMessage);
      window.removeEventListener('popstate', onHistory);
    };
  }, [carrierEntry, operators]);

  function dismissNotice() {
    clearNoticeLink(openNotice);
    setOpenNotice(null);
  }
  const cachedWorkspace=savedAllowed&&!officeEntry&&savedMembership?.operators.length&&(showSaved||operators===null);
  const availableOperators=cachedWorkspace?savedMembership.operators:operators;
  if(savedAllowed&&!savedChecked&&!operators&&!error)return <OpeningWorkspace/>;
  if(savedAllowed&&(session.offlineOnly||navigator.onLine===false)&&!savedMembership?.operators.length)
    return <section className={styles.notice}><p role="status">No saved workspace is available on this phone yet. Connect once to open and save your information.</p><button type="button" onClick={()=>{onReconnect?.();setRetry(value=>value+1);}}>Try connecting again</button><button type="button" onClick={onSignOut}>Sign out</button></section>;
  if (officeEntry || (!error && operators?.length===0))
    return <CompanyOffice session={session}
      renderOwnerTools={carrierEntry ? operator=><Workspace key={operator.id} operator={operator} userId={session.user.id}/> : undefined}/>;
  if (!error && availableOperators === null) return <OpeningWorkspace />;
  if (error&&!cachedWorkspace) return <section className={styles.notice}><p role="alert">Could not verify your operator access.</p>
    <button type="button" onClick={()=>setRetry(v=>v+1)}>Check access again</button></section>;
  const chosen=chooseOperatorWorkspace({userId:session.user.id,operators:availableOperators},{requestedId:selected});
  const operator = availableOperators?.find(o=>o.id===chosen);
  const workspacePicker = availableOperators?.length > 1 && (
        <label className={styles.select}>
          Workspace
          <select value={chosen} onChange={(e) => { dismissNotice(); setSelected(e.target.value); }}>
            {availableOperators.map((o) => (
              <option key={o.id} value={o.id}>
                {o.company_name} · {o.driver_name}
              </option>
            ))}
          </select>
        </label>
      );
  return operator && <OperatorLocalWorkspace key={operator.id} operator={operator} session={session} operators={availableOperators} workspacePicker={workspacePicker} onSignOut={onSignOut}
    openNotice={openNotice} onNoticeOpened={clearNoticeLink} onDismissNotice={dismissNotice} offlineStatus={offlineStatus}
    onAccessDenied={()=>{accessRevision.current++;revokeSavedUser(session.user.id);setSavedMembership(null);setOperators(null);setShowSaved(false);setError(true);}}/>;

}

export default function OperatorPortal({ client, carrierEntry = false }) {
  const [auth, setAuth] = useState({ ready: false, session: null });
  const [activationMode,setActivationMode]=useState(false);
  const [activationActive,setActivationActive]=useState(false);
  const [passwordEntry,setPasswordEntry]=useState(false);
  const [signoutError, setSignoutError] = useState(false);
  const [savedIdentity,setSavedIdentity]=useState(null);
  const [authWaitError,setAuthWaitError]=useState(false);
  const lastUser=useRef(null);
  const signedOutLocally=useRef(false);
  const returningFromEmail = useRef(false);
  const readingRoot = useRef(null);
  useEffect(()=>{
    setActivationMode(new URLSearchParams(window.location.search).get('activate')==='1');
  },[]);
  useEffect(() => {
    if (!carrierEntry) return enableReadingZoom(readingRoot.current);
  }, [carrierEntry]);
  useEffect(() => {
    // The PKCE client removes the code from the URL as it completes sign-in.
    if (!carrierEntry && new URLSearchParams(window.location.search).has('code')) returningFromEmail.current = true;
    if(!carrierEntry&&!operatorAuthReturn(window.location.href)){
      const identity=readStoredOperatorIdentity();setSavedIdentity(identity);lastUser.current=identity?.userId||null;
    }
    const timeout=setTimeout(()=>setAuthWaitError(true),10000);
    const {
      data: { subscription },
    } = (client || operatorClient()).auth.onAuthStateChange((_event, session) => {
      clearTimeout(timeout);setAuthWaitError(false);
      if(signedOutLocally.current&&session&&_event!=='SIGNED_IN')return;
      if(_event==='SIGNED_IN')signedOutLocally.current=false;
      if(_event==='SIGNED_OUT'){
        revokeSavedUser(lastUser.current);
        setSavedIdentity(null);lastUser.current=null;
      }else if(session?.user?.id){
        if(lastUser.current&&lastUser.current!==session.user.id)revokeSavedUser(lastUser.current);
        lastUser.current=session.user.id;
        if(!carrierEntry&&!operatorAuthReturn(window.location.href))setSavedIdentity({userId:session.user.id,email:session.user.email||''});
      }
      setAuth({ ready: true, session });
      setSignoutError(false);
    });
    return () => {clearTimeout(timeout);subscription.unsubscribe();};
  }, [client, carrierEntry]);
  const reconnectAuth=useCallback(async()=>{
    if(navigator.onLine===false||signedOutLocally.current)return;
    try{
      const result=await readDeadline((client||operatorClient()).auth.getSession(),8000);
      if(result.error)throw result.error;
      if(result.data?.session&&!signedOutLocally.current)setAuth({ready:true,session:result.data.session});
    }catch(error){
      if(isAccessDenied(error)){
        revokeSavedUser(lastUser.current);
        setSavedIdentity(null);setAuth({ready:true,session:null});
      }
    }
  },[client]);
  useEffect(()=>{window.addEventListener('online',reconnectAuth);return()=>window.removeEventListener('online',reconnectAuth);},[reconnectAuth]);
  async function signOut() {
    const portalClient = client || operatorClient();
    const userId=auth.session?.user?.id||savedIdentity?.userId||lastUser.current;
    signedOutLocally.current=true;
    if(userId){revokeSavedUser(userId);void operatorOfflineStore.forgetUser(userId).catch(()=>{});}
    lastUser.current=null;setSavedIdentity(null);setAuth({ready:true,session:null});
    await readDeadline(forgetDriverPhoneAlerts(portalClient),2500).catch(() => {});
    const { error } = await readDeadline(portalClient.auth.signOut({ scope: 'local' }),8000).catch(error=>({error}));
    setSignoutError(Boolean(error));
    return !error;
  }
  async function leaveActivation(usePassword=false){
    if(activationActive&&auth.session&&!await signOut())throw Error('Could not sign out. Try again.');
    const url=new URL(window.location.href);url.searchParams.delete('activate');
    window.history.replaceState(window.history.state,'',url);
    setActivationMode(false);setActivationActive(false);setPasswordEntry(usePassword);
  }
  function openActivation(){setActivationMode(true);setActivationActive(false);}
  return (
    <PortalSession.Provider value={client || null}><main ref={readingRoot} data-reading-surface={carrierEntry ? undefined : true} className={styles.page}>
      <header className={carrierEntry ? styles.header : styles.header+' '+styles.driverHeader}>
        <div className={styles.wrap}>
          <span className={styles.brand}>
            <i aria-hidden="true" />{carrierEntry ? 'Road Ready' : 'RoadReady'}
          </span>
          {carrierEntry && <a className={styles.back} href="/">Back to RoadReady</a>}
          {auth.session && (
            <button type="button" onClick={activationActive?()=>leaveActivation(false).catch(()=>setSignoutError(true)):signOut}>
              Sign out
            </button>
          )}
        </div>
      </header>
      {signoutError && (
        <p role="alert" className={styles.notice}>
          Could not sign out. Try again.
        </p>
      )}
      {!auth.ready ? (
        !carrierEntry&&savedIdentity ? <Membership key={savedIdentity.userId} session={{user:{id:savedIdentity.userId,email:savedIdentity.email},offlineOnly:true}} carrierEntry={false} returningFromEmail={false} onSignOut={signOut} onReconnect={reconnectAuth}/>
          : authWaitError ? <section className={styles.notice}><p role="alert">The connection is taking too long. Try opening your workspace again.</p><button type="button" onClick={()=>window.location.reload()}>Retry opening</button></section>
          : carrierEntry ? <p role="status" className={styles.notice}>Opening Road Ready…</p> : <OpeningWorkspace />
      ) : activationMode&&(!auth.session||activationActive) ? (
        <CompanyActivation back={leaveActivation} onSessionStarting={()=>setActivationActive(true)}/>
      ) : auth.session ? (
        <Membership key={auth.session.user.id} session={auth.session} carrierEntry={carrierEntry} returningFromEmail={returningFromEmail.current} onSignOut={signOut} onReconnect={reconnectAuth} />
      ) : !carrierEntry&&savedIdentity&&typeof navigator!=='undefined'&&navigator.onLine===false ? (
        <Membership key={savedIdentity.userId} session={{user:{id:savedIdentity.userId,email:savedIdentity.email},offlineOnly:true}} carrierEntry={false} returningFromEmail={false} onSignOut={signOut} onReconnect={reconnectAuth}/>
      ) : carrierEntry ? (
        <Login carrier client={client} onActivation={openActivation} passwordEntry={passwordEntry}/>
      ) : (
        <Login onActivation={openActivation} passwordEntry={passwordEntry}/>
      )}
    </main></PortalSession.Provider>
  );
}
