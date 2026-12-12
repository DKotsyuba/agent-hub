/** Full-screen interruption shown instead of the application while the Hub server itself is unreachable. */
import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, ServerOff } from 'lucide-react';
import { Button } from '../components/ui/button';
import { useWebText } from './ui';

/**
 * The only thing on screen during a confirmed server loss: no navigation, shortcuts or dialogs exist behind it because the
 * shell is not mounted. `retry` starts (or joins) a health probe and resolves true once the server answered.
 */
export function ConnectionLost({ retry }: { retry: () => Promise<boolean> }) {
  const { label } = useWebText();
  const button = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    alive.current = true;
    // The previous focus target (a link, a dialog trigger) is gone with the shell; the only control is the next stop.
    button.current?.focus({ preventScroll: true });
    return () => { alive.current = false; };
  }, []);
  /** Ignores a press while a probe runs; aria-disabled keeps the button focusable, unlike `disabled`. */
  async function press() {
    if (busy) return;
    setBusy(true);
    setRefused(false);
    const recovered = await retry().catch(() => false);
    if (!alive.current) return;
    setBusy(false);
    setRefused(!recovered);
  }
  return <main className="web-lost" aria-labelledby="web-lost-title" aria-describedby="web-lost-hint">
    <div className="web-lost-card">
      <div className="web-lost-mark" aria-hidden="true"><ServerOff size={34} strokeWidth={1.6} /></div>
      <div className="web-lost-text" role="alert">
        <h1 id="web-lost-title">{label('Connection lost')}</h1>
        <p id="web-lost-hint">{label('Connection lost hint')}</p>
      </div>
      <Button ref={button} size="lg" className="web-lost-retry" aria-disabled={busy} aria-busy={busy} data-busy={busy || undefined} onClick={() => void press()}>
        {busy ? <LoaderCircle size={16} className="web-lost-spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
        {label('Retry connection')}
      </Button>
      <p className="web-lost-status" role="status">{busy ? label('Checking connection') : refused ? label('Still no connection') : ''}</p>
    </div>
  </main>;
}
