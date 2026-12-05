import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';

const file='source/src/app/App.jsx';
const source=readFileSync(file,'utf8');
const anchor='  const [offlineHydrated, setOfflineHydrated] = useState(false);';
if(!source.includes('previousLogbookView')){
  assert.equal(source.split(anchor).length,2,'Expected a single app navigation owner');
  writeFileSync(file,source.replace(anchor,anchor+`
  const previousLogbookView = useRef(state.view);
  React.useLayoutEffect(() => {
    const fromHome = previousLogbookView.current === 'logs';
    previousLogbookView.current = state.view;
    if (fromHome && state.view === 'logbook' && window.matchMedia('(max-width:650px)').matches) {
      document.scrollingElement?.scrollTo({top:0,behavior:'instant'});
    }
  }, [state.view]);
`));
}
