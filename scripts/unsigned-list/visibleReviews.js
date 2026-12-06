// Only one visible row uses the advisory worker at a time. Scrolling away
// cancels long-running historical checks so they cannot delay the new rows.
export function visibleReviews(host) {
  const pending = new Map();
  const visible = new Set();
  let observer;
  let timer;
  let active;

  function schedule() {
    if (active || timer !== undefined || !visible.size) return;
    timer = host.setTimeout(() => {
      timer = undefined;
      const row = visible.values().next().value;
      if (!row) return;
      visible.delete(row);
      const work = pending.get(row);
      const controller = new AbortController();
      active = { row, controller };
      Promise.resolve().then(() => {
        if (!controller.signal.aborted) return work(controller.signal);
      }).finally(() => {
        if (active?.controller !== controller) return;
        active = undefined;
        pending.delete(row);
        visible.delete(row);
        observer.unobserve(row);
        schedule();
      });
    }, 16);
  }

  function pause(row) {
    visible.delete(row);
    if (active?.row === row) {
      const {controller} = active;
      active = undefined;
      controller.abort();
    }
  }

  return (row, work) => {
    pending.set(row, work);
    observer ??= new host.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) pause(entry.target);
        else if (pending.has(entry.target) && active?.row !== entry.target) visible.add(entry.target);
      }
      schedule();
    });
    observer.observe(row);
    return () => {
      if (pending.get(row) !== work) return;
      pause(row);
      pending.delete(row);
      observer.unobserve(row);
      if (pending.size) schedule();
      else {
        observer.disconnect();
        observer = undefined;
        host.clearTimeout(timer);
        timer = undefined;
      }
    };
  };
}
