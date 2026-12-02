import { useEffect, useState } from 'react';

// Full-screen intro shown before the app. It slides up to reveal the app when the page inside
// posts {type: 'apw:enter'} (its "See it in action" button, or Esc). The page itself is a
// deploy-only file; if the server doesn't have one, the app opens directly.
interface Props {
  open: boolean;
  nonce: number; // bump to restart the page's animation on reopen
  theme: string;
  onEnter: () => void;
}

export default function Overview({ open, nonce, theme, onEnter }: Props) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === 'apw:enter') onEnter();
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onEnter]);
  // Esc works whether focus is in the page or in the app around it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onEnter(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onEnter]);
  useEffect(() => setLoaded(false), [nonce, theme]);

  return (
    <div className={`overview ${open ? 'open' : ''}`} aria-hidden={!open}>
      <iframe
        key={`${nonce}-${theme}`}
        title="Overview"
        src={`/overview.html?embed=1&theme=${theme}`}
        onLoad={() => setLoaded(true)}
        style={{ opacity: loaded ? 1 : 0 }}
        tabIndex={open ? 0 : -1}
      />
    </div>
  );
}
