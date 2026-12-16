import { useEffect, useState } from 'react';
import { Button } from './ui/button';
import '../styles/version-notice.css';

declare const __WEB_BUILD__: string;

export function VersionNotice() {
  const [available, setAvailable] = useState('');
  const [dismissed, setDismissed] = useState('');
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const controller = new AbortController();
    let busy = false;
    async function check() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const response = await fetch('/web-version.json', {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) return;
        const { buildId } = await response.json();
        if (!controller.signal.aborted && typeof buildId === 'string' && buildId.trim())
          setAvailable(buildId === __WEB_BUILD__ ? '' : buildId);
      } catch { /* Offline editing should remain uninterrupted. */ }
      finally { busy = false; }
    }
    void check();
    const timer = window.setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  return available && available !== dismissed ? <aside className="web-version-notice" role="status">
    <span>网页已更新。请先保存编辑和未发送的文字，再刷新页面。</span>
    <Button size="sm" variant="outline" onClick={() => setDismissed(available)}>知道了</Button>
  </aside> : null;
}
