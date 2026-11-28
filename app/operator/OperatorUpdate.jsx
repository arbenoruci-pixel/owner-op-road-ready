'use client';

import { useEffect, useState } from 'react';
import { watchOperatorBuild } from './operatorUpdate.js';
import styles from './operatorUpdate.module.css';

export default function OperatorUpdate() {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    const watcher = watchOperatorBuild(window, document, process.env.NEXT_PUBLIC_OWNER_OP_APP_BUILD, setStatus);
    return () => watcher.stop();
  }, []);
  if (!status) return null;
  return <aside className={styles.notice} data-operator-update-control role="status">
    RoadReady will update automatically when you finish here.
  </aside>;
}
