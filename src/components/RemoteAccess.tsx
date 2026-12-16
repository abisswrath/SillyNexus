import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { applyRemote, fetchHealth, fetchRemoteStatus } from '../api.ts';
import type { RemoteStatus } from '../api.ts';
import { Field } from './common.tsx';

const MIN_PASSPHRASE = 12;
const MAX_PASSPHRASE = 1024;

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(id);
      resolve(false);
    };
    const id = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** A QR code for an address, drawn as one SVG path so a phone camera can open it. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { size: n + 8, path: d };
  }, [text]);
  return (
    <svg className="qr-code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

function Address({ url, qrLabel }: { url: string; qrLabel: string }) {
  const [copied, setCopied] = useState(false);
  const [copyErr, setCopyErr] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => { setCopied(false); setCopyErr(false); }, [url]);
  const copy = async () => {
    setCopyErr(false);
    if (!navigator.clipboard?.writeText) { setCopyErr(true); return; }
    try {
      await navigator.clipboard.writeText(url);
      if (mountedRef.current) setCopied(true);
    } catch {
      if (mountedRef.current) { setCopied(false); setCopyErr(true); }
    }
  };
  return (
    <div className="remote-address">
      <QrCode text={url} label={qrLabel} />
      <div className="stack">
        <code className="remote-url">{url}</code>
        <div className="row">
          <button type="button" className="ghost small-btn" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy address'}</button>
        </div>
        {copyErr && <p className="hint" role="alert">Could not copy automatically — select the address above.</p>}
      </div>
    </div>
  );
}

/** Restarts are quick, but a rebuild by the launcher can take a little while. */
async function waitForRestart(signal: AbortSignal): Promise<boolean> {
  if (!(await sleep(2500, signal))) return false;
  const until = Date.now() + 5 * 60 * 1000;
  while (Date.now() < until) {
    if (signal.aborted) return false;
    try {
      if ((await fetchHealth()).reachable) return !signal.aborted;
    } catch { /* server still restarting */ }
    if (!(await sleep(2000, signal))) return false;
  }
  return false;
}

/** Settings card that walks through home-network and Tailscale access. */
export function RemoteAccessCard() {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [lan, setLan] = useState(false);
  const [ts, setTs] = useState(false);
  const [authMode, setAuthMode] = useState<'none' | 'passphrase'>('none');
  const [passphrase, setPassphrase] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; warn?: boolean; link?: string } | null>(null);
  // What is saved (it may differ from what runs until the restart).
  const [saved, setSaved] = useState<{ lan: boolean; ts: boolean; authMode: 'none' | 'passphrase' } | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const restartAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current++;
      restartAbortRef.current?.abort();
      setPassphrase('');
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setChecking(true);
    try {
      // Ask only servers that can set up other devices, so others don't log a failed request.
      if (!(await fetchHealth()).remote) {
        if (!mountedRef.current || seq !== loadSeqRef.current) return;
        setChecking(false);
        setError('Remote access setup is not available on this server.');
        return;
      }
      const r = await fetchRemoteStatus();
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setChecking(false);
      if (!r.ok) { setError(r.message); return; }
      setError(null);
      setStatus(r);
      setSaved((s) => {
        // After a save that waits for a manual restart, keep showing the saved choice.
        const next = r.pendingRestart && s
          ? s
          : { lan: r.lan.enabled, ts: r.tailscale.enabled, authMode: (r.passphraseSet ? 'passphrase' : 'none') as 'none' | 'passphrase' };
        setLan(next.lan);
        setTs(next.ts);
        setAuthMode(next.authMode);
        return next;
      });
    } catch {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setChecking(false);
      setError('Could not reach the SillyNexus server to read remote access settings.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) return <section className="card stack" aria-labelledby="remote-heading"><h3 id="remote-heading">Play on your phone or other devices</h3><p className="hint">{error}</p></section>;
  if (!status) return <section className="card stack" aria-labelledby="remote-heading"><h3 id="remote-heading">Play on your phone or other devices</h3><p className="hint">Checking…</p></section>;

  const t = status.tailscale;
  const tsReady = t.installed && t.state === 'Running' && !!t.dnsName && t.https;
  const trimmedPass = passphrase.trim();
  const passHasNewline = /[\r\n]/.test(passphrase);
  const typingNewPass = authMode === 'passphrase' && trimmedPass.length > 0;
  const changed = !saved || lan !== saved.lan || ts !== saved.ts || authMode !== saved.authMode || typingNewPass;
  const needsNewPass = authMode === 'passphrase' && (!status.passphraseSet || passphrase.length > 0);
  const passError = !needsNewPass
    ? null
    : passHasNewline
      ? 'The access passphrase must be a single line.'
      : trimmedPass.length > 0 && trimmedPass.length < MIN_PASSPHRASE
        ? `The access passphrase needs at least ${MIN_PASSPHRASE} characters.`
        : trimmedPass.length > MAX_PASSPHRASE
          ? `The access passphrase can be at most ${MAX_PASSPHRASE} characters.`
          : null;
  const passOk = authMode === 'none' || !needsNewPass || (!passHasNewline && trimmedPass.length >= MIN_PASSPHRASE && trimmedPass.length <= MAX_PASSPHRASE);

  const save = async () => {
    if (saving || !passOk) return;
    setSaving(true);
    setNotice({ text: ts && !status.tailscale.enabled ? 'Publishing SillyNexus on your tailnet…' : 'Saving…' });
    const clearingPass = authMode === 'none' && status.passphraseSet;
    try {
      const r = await applyRemote({
        lan,
        tailscale: ts,
        noAuth: authMode === 'none',
        ...(clearingPass ? { clearPassphrase: true } : {}),
        ...(authMode === 'passphrase' && trimmedPass ? { passphrase: trimmedPass } : {}),
      });
      if (!mountedRef.current) return;
      if (!r.ok) { setSaving(false); setNotice({ text: r.message, warn: true, link: r.enableUrl }); return; }
      if (!r.restarting) {
        setSaving(false);
        setSaved({ lan, ts, authMode });
        setPassphrase('');
        setNotice({ text: 'Saved. Close SillyNexus and start it again to apply these settings.' });
        setStatus((s) => (s ? { ...s, pendingRestart: true, passphraseSet: authMode === 'passphrase', noAuth: authMode === 'none' } : s));
        return;
      }
      setPassphrase('');
      setNotice({ text: 'Saved. SillyNexus is restarting… this page reloads by itself.' });
      restartAbortRef.current?.abort();
      const ac = new AbortController();
      restartAbortRef.current = ac;
      const back = await waitForRestart(ac.signal);
      if (!mountedRef.current || ac.signal.aborted) return;
      if (back) window.location.reload();
      else { setSaving(false); setNotice({ text: 'SillyNexus has not come back yet. Check its window on this computer for errors, then reload this page.', warn: true }); }
    } catch {
      if (!mountedRef.current) return;
      setSaving(false);
      setNotice({ text: 'Could not save the other-device settings. Check your connection and try again.', warn: true });
    }
  };

  return (
    <section className="card stack" aria-labelledby="remote-heading">
      <h3 id="remote-heading">Play on your phone or other devices</h3>
      <p className="hint">
        By default only this computer can open SillyNexus. Turn on home Wi‑Fi and/or Tailscale below. You can run completely passwordless on a private network (like your Tailscale tailnet or home Wi‑Fi), or add an optional server login passphrase.
      </p>

      <fieldset className="stack remote-way">
        <legend>Server login password</legend>
        <div className="choice-options">
          <label className={authMode === 'none' ? 'selected' : ''}>
            <input type="radio" name="server-auth-mode" checked={authMode === 'none'} onChange={() => { setAuthMode('none'); setPassphrase(''); }} />
            No password (instant open)
          </label>
          <label className={authMode === 'passphrase' ? 'selected' : ''}>
            <input type="radio" name="server-auth-mode" checked={authMode === 'passphrase'} onChange={() => setAuthMode('passphrase')} />
            Require access passphrase
          </label>
        </div>
        {authMode === 'none' ? (
          <p className={lan || ts ? 'hint' : 'hint'}>
            {status.passphraseSet
              ? 'Saving will remove the current server passphrase so every device opens directly without signing in. Only use passwordless hosting on private networks (Tailscale or trusted home Wi‑Fi), never on the public internet.'
              : lan || ts
                ? 'No login screen on any device. Great for a private Tailscale network or trusted home Wi‑Fi — do not expose this port to the public internet without a passphrase.'
                : 'No login screen. Only this computer can open SillyNexus unless you turn on Wi‑Fi or Tailscale below.'}
          </p>
        ) : (
          <Field
            label={status.passphraseSet ? 'Change access passphrase (optional)' : 'Access passphrase'}
            hint={`At least ${MIN_PASSPHRASE} characters on a single line. Every device signs in once and remembers its session for 30 days. Saved in .env.local on this computer.`}
          >
            <div className="row">
              <input
                aria-label="Access passphrase"
                type={showPass ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                maxLength={MAX_PASSPHRASE}
                placeholder={status.passphraseSet ? 'Leave blank to keep current passphrase' : ''}
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                aria-invalid={passphrase !== '' && !passOk}
              />
              <button type="button" className="ghost small-btn" onClick={() => setShowPass((v) => !v)}>{showPass ? 'Hide' : 'Show'}</button>
            </div>
          </Field>
        )}
        {passError && <p className="warn" role="alert">{passError}</p>}
      </fieldset>

      <fieldset className="stack remote-way">
        <legend>At home, on the same Wi‑Fi</legend>
        <label className="switch">
          <input type="checkbox" checked={lan} onChange={(e) => setLan(e.target.checked)} />
          <span>Allow devices on my home network</span>
        </label>
        {status.lan.enabled && status.lan.urls.length > 0 && (
          <>
            <p className="hint">On your phone, connected to the same Wi‑Fi, scan this code or type the address:</p>
            {status.lan.urls.slice(0, 2).map((u) => <Address key={u} url={u} qrLabel={`QR code for ${u}`} />)}
            <ol className="remote-steps">
              <li>The first time, the phone warns that the connection is not private. That is expected: SillyNexus made its own certificate on this computer. Tap <strong>Advanced → Proceed</strong> (Chrome) or <strong>Show Details → visit this website</strong> (Safari).</li>
              <li>Sign in with your access passphrase.</li>
              <li>Open a story with its password, as on this computer.</li>
            </ol>
            <details className="hint">
              <summary>The page does not load on the phone?</summary>
              <ul>
                <li>Both devices must be on the same Wi‑Fi (not a guest network).</li>
                <li>When Windows asks whether Node.js may use the network, choose <strong>Allow</strong>. Your Wi‑Fi must be a <strong>Private</strong> network in Windows (Settings → Network &amp; internet → Wi‑Fi → your network).</li>
                <li>Still blocked? In PowerShell <em>as administrator</em> on this computer: <code>{`New-NetFirewallRule -DisplayName SillyNexus -Direction Inbound -Protocol TCP -LocalPort ${status.lan.port} -Action Allow -Profile Private`}</code></li>
                {status.lan.fingerprint && <li>Certificate fingerprint (SHA-256), if your browser shows it: <code className="fingerprint">{status.lan.fingerprint}</code></li>}
              </ul>
            </details>
          </>
        )}
        {status.lan.enabled && status.lan.addressChanged && <p className="warn">This computer’s network address changed. Restart SillyNexus to use the new one.</p>}
        {lan && status.lan.addresses.length === 0 && <p className="warn">This computer is not connected to a home network right now.</p>}
        {!status.lan.enabled && <p className="hint">Works only inside your home. Nothing changes on your router.</p>}
      </fieldset>

      <fieldset className="stack remote-way">
        <legend>Anywhere, with Tailscale (free)</legend>
        <p className="hint">Tailscale links your own devices privately, at home or away, with a trusted HTTPS certificate and no router changes. It is free for personal use.</p>
        {!t.installed && (
          <ol className="remote-steps">
            <li>Install Tailscale on this computer from <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a> and sign in.</li>
            <li>Install the Tailscale app on your phone and sign in with the same account.</li>
            <li>Come back here and press <strong>Check again</strong>.</li>
          </ol>
        )}
        {t.installed && t.state !== 'Running' && <p className="warn">Tailscale is installed but not connected. Open Tailscale on this computer, sign in, then press <strong>Check again</strong>.</p>}
        {t.installed && t.state === 'Running' && !t.https && (
          <ol className="remote-steps">
            <li>Open the <a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noreferrer">Tailscale admin console → DNS</a>.</li>
            <li>Under <strong>HTTPS Certificates</strong>, press <strong>Enable HTTPS</strong>.</li>
            <li>Come back here and press <strong>Check again</strong>.</li>
          </ol>
        )}
        {(tsReady || status.tailscale.enabled || ts) && (
          <label className="switch">
            <input type="checkbox" checked={ts} disabled={!ts && !tsReady} onChange={(e) => setTs(e.target.checked)} />
            <span>Publish SillyNexus on my tailnet{t.dnsName ? ` (${t.dnsName})` : ''}</span>
          </label>
        )}
        {status.tailscale.enabled && status.tailscale.url && (
          <>
            <p className="hint">On your phone, with the Tailscale app connected, scan this code or type the address:</p>
            <Address url={status.tailscale.url} qrLabel={`QR code for ${status.tailscale.url}`} />
          </>
        )}
        <div className="row"><button type="button" className="ghost small-btn" disabled={checking} onClick={() => void load()}>{checking ? 'Checking…' : 'Check again'}</button></div>
      </fieldset>

      {(status.bindHost !== '127.0.0.1' || status.manualHosts.length > 0) && (
        <p className="hint">Also set by hand in .env.local, and kept as they are: {[status.bindHost !== '127.0.0.1' ? `SILLYNEXUS_HOST=${status.bindHost}` : '', status.manualHosts.length ? `SILLYNEXUS_ALLOWED_HOSTS=${status.manualHosts.join(',')}` : ''].filter(Boolean).join(' · ')}</p>
      )}
      {status.envOverrides.length > 0 && <p className="hint">Set in the system environment (not editable here): {status.envOverrides.join(', ')}.</p>}
      {status.pendingRestart && !status.launcher && !notice && <p className="warn">Saved changes apply after you restart SillyNexus.</p>}

      <div className="row">
        <button type="button" disabled={!changed || !passOk || saving} onClick={() => void save()}>
          {status.launcher ? 'Save and restart' : 'Save'}
        </button>
      </div>
      {notice && (
        <p className={notice.warn ? 'warn' : 'hint'} role="status" aria-live="polite">
          {notice.text} {notice.link && <a href={notice.link} target="_blank" rel="noreferrer">Open Tailscale</a>}
        </p>
      )}
    </section>
  );
}
