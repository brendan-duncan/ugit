import React, { useEffect, useRef, useState } from 'react';
import { loreLogin, resolveLoreBin } from '../lore';
import './Dialog.css';

interface LoreLoginDialogProps {
  serverUrl: string;
  onClose: () => void;
  onLoggedIn: () => void;
}

/** Logs in to a Lore server through the browser, showing what the CLI prints meanwhile. */
function LoreLoginDialog({ serverUrl, onClose, onLoggedIn }: LoreLoginDialogProps) {
  const [output, setOutput] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const start = async () => {
    const abort = new AbortController();
    abortRef.current = abort;
    setOutput([]);
    setError(null);
    setRunning(true);
    try {
      await loreLogin(resolveLoreBin(), serverUrl, line => setOutput(prev => [...prev, line]), abort.signal);
      if (!abort.signal.aborted) onLoggedIn();
    } catch (err) {
      if (!abort.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!abort.signal.aborted) setRunning(false);
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog-content" onClick={(e) => e.stopPropagation()} style={{ minWidth: 480 }}>
        <div className="dialog-header"><h3>Log In to Server</h3></div>
        <div className="dialog-body">
          <div className="dialog-message">
            Log in to <code>{serverUrl}</code> through your browser. Lore keeps the login on this computer.
          </div>
          {output.length > 0 && <pre style={{ fontSize: '0.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 180, overflow: 'auto' }}>{output.join('\n')}</pre>}
          {error && <div style={{ color: 'var(--danger-color)', fontSize: '0.85rem', whiteSpace: 'pre-wrap' }}>{error}</div>}
        </div>
        <div className="dialog-footer">
          <button className="button-primary" disabled={running} onClick={start}>
            {running ? 'Waiting for the browser…' : error ? 'Try Again' : 'Log In'}
          </button>
          <button className="button-secondary" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

export default LoreLoginDialog;
