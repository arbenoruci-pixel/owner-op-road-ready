import React, {useRef, useState} from 'react';
import {GRAPH, graphX, graphY} from './graphGeometryV110.js';
import {timeLabel} from '../../shared/utils/time.js';

const statusNames = {SB:'Sleeper', OFF:'Off Duty', ON:'On Duty', D:'Driving'};

export default function SharedBoundaryHandles({boundaries, onMove}) {
  const pointer = useRef(null);
  const skipClick = useRef(false);
  const [drag, setDrag] = useState(null);
  const clockMinute = (initial, offset, width) => Math.max(0, Math.min(1440,
    Math.round(initial + offset / width * GRAPH.width / (GRAPH.width - GRAPH.left - GRAPH.right) * 1440)));

  function start(event, boundary) {
    if (!event.isPrimary || event.button !== 0) return;
    const rect = event.currentTarget.ownerSVGElement.getBoundingClientRect();
    if (!rect.width) return;
    skipClick.current = false;
    pointer.current = {id:event.pointerId, x:event.clientX, width:rect.width, boundary};
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }
  function move(event) {
    const p = pointer.current;
    if (!p || p.id !== event.pointerId || Math.abs(event.clientX - p.x) < 4) return;
    const minute = clockMinute(p.boundary.minute, event.clientX - p.x, p.width);
    setDrag({boundary:p.boundary, minute});
  }
  function stop(event, cancelled) {
    const p = pointer.current;
    if (!p || p.id !== event.pointerId) return;
    pointer.current = null;
    setDrag(null);
    event.currentTarget.releasePointerCapture?.(p.id);
    if (cancelled || Math.abs(event.clientX - p.x) < 4) return;
    event.preventDefault();
    event.stopPropagation();
    skipClick.current = true;
    onMove(p.boundary, clockMinute(p.boundary.minute, event.clientX - p.x, p.width));
  }
  return <>
    {boundaries.map(b=><line key={b.id} data-duty-boundary={b.id} className="rr-boundary-target"
      x1={graphX(b.minute)} x2={graphX(b.minute)} y1={graphY(b.leftStatus)} y2={graphY(b.rightStatus)}
      vectorEffect="non-scaling-stroke" stroke="transparent" strokeWidth="14"
      tabIndex="0" role="button" aria-label={`Edit time: ${statusNames[b.leftStatus]} ends and ${statusNames[b.rightStatus]} starts at ${timeLabel(b.minute,true)}`}
      style={{touchAction:'none',cursor:'ew-resize'}}
      onPointerDown={e=>start(e,b)} onPointerMove={move} onPointerUp={e=>stop(e,false)} onPointerCancel={e=>stop(e,true)}
      onClick={e=>{e.stopPropagation();if (skipClick.current) {skipClick.current=false;return;}onMove(b,b.minute);}}
      onKeyDown={e=>{if (e.key==='Enter' || e.key===' ') {e.preventDefault();e.stopPropagation();onMove(b,b.minute);}}}
    />)}
    {drag && <line x1={graphX(drag.minute)} x2={graphX(drag.minute)} y1={GRAPH.top} y2={GRAPH.top+4*GRAPH.row}
      stroke="#175bc1" strokeDasharray="6 4" strokeWidth="2.5" vectorEffect="non-scaling-stroke" pointerEvents="none" />}
  </>;
}
