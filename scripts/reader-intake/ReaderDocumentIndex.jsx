'use client';
import React,{useEffect,useState} from 'react';
import {confirmPacketBoundaries} from '../../../../packages/smart-reader-core/src/packetReview.js';
import {groupName,pageLabel,readerGroups} from './readerPresentation.js';

export function ReaderNames({reading}) {
  const groups = readerGroups(reading);
  if (!groups.some(g => g.kind === 'unknown' && g.description || groups.length > 1)) return null;
  return <section className="rr-reader-index" aria-label="Contents of original">
    <h3>{groups.length > 1 ? 'Documents in this original' : 'Document reading'}</h3>
    <ol>{groups.map(group => {
      const info = group.description || {};
      const title = groupName(group);
      return <li key={group.id}>
        <strong>{title}</strong> <small>{pageLabel(group.numbers)}</small>
        {(info.issuer || info.date) && <p>{[info.issuer,info.date].filter(Boolean).join(' · ')}</p>}
        {group.kind === 'unknown' && <p>{info.legibility === 'unreadable' ? 'Check the original or retake the page for clearer text.' : info.legibility === 'readable' ? 'Readable text. Choose a filing type if you recognize the document.' : 'Check the type against the original.'}</p>}
        {info.excerpt && group.kind === 'unknown' && info.excerpt !== title && <p><q>{info.excerpt}</q></p>}
        {info.titleEvidence && <details><summary>Source of suggested name</summary><p>{pageLabel([info.titleEvidence.pageNumber])} · <q>{info.titleEvidence.quote}</q></p></details>}
        {group.boundaryReview && <small>Page grouping needs review</small>}
      </li>;
    })}</ol>
  </section>;
}

function PagePreview({page,file}) {
  const [open,setOpen] = useState(false);
  const [url,setUrl] = useState('');
  useEffect(() => {
    if (!open || !file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  },[open,file]);
  const lines = page.observations?.find(o => o.lines?.some(line => line.text?.trim()))?.lines;
  if (!file && !lines?.length) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>View page {page.number}</summary>
    {open && (file && url ? <img src={url} alt={'Original page ' + page.number}/> : <p>{lines?.map(l => l.text).join(' ').slice(0,500)}</p>)}
  </details>;
}

function BoundaryEditor({result,sources,onConfirm,disabled}) {
  const groups = result.documents;
  const [starts,setStarts] = useState(() => new Set(groups.map(g => g.pageIds[0])));
  const [error,setError] = useState('');
  function toggle(id) {
    setError('');
    setStarts(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function confirm() {
    try {
      const startPageIds = result.pages.filter(p => starts.has(p.id)).map(p => p.id);
      onConfirm(confirmPacketBoundaries(result,{documentId:result.documentId,expectedRevision:result.reviewRevision,startPageIds,userConfirmed:true}));
    } catch (reason) { setError(reason.message); }
  }
  return <details className="rr-reader-boundaries"><summary>Review page grouping</summary>
    <p>Mark the first page of each document. All pages stay in the original.</p>
    {result.pages.map((page,i) => <div key={page.id}><label><input type="checkbox" disabled={!i || disabled} checked={starts.has(page.id)} onChange={() => toggle(page.id)}/> Page {page.number} starts a document</label>
      <PagePreview page={page} file={sources?.[result.documentId+':'+page.id+':original']}/>
    </div>)}
    <button type="button" disabled={disabled} onClick={confirm}>Confirm page grouping</button>
    {error && <p role="alert">{error}</p>}
  </details>;
}

export function ReaderContentReview({result,sources,disabled,onConfirm}) {
  return <><ReaderNames reading={result}/>
    {result.pages.length > 1 && <BoundaryEditor key={result.documentId + ':' + result.reviewRevision} result={result} sources={sources} disabled={disabled} onConfirm={onConfirm}/>}
    {result.packetBoundaries?.confirmed && <p role="status">Page grouping confirmed.</p>}
  </>;
}
