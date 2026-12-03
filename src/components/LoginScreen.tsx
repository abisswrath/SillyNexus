import { useState, type FormEvent } from 'react';
import { login } from '../api.ts';

export function LoginScreen({ onSignedIn }: { onSignedIn: () => void }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pass || busy) return;
    setBusy(true);
    setError('');
    const r = await login(pass);
    setBusy(false);
    if (r.ok) {
      setPass('');
      onSignedIn();
    } else setError(r.message);
  };
  return (
    <main className="login-screen">
      <form className="card stack login-card" onSubmit={(e) => void submit(e)}>
        <h1>SillyNexus</h1>
        <p className="muted">This server is protected. Enter the passphrase set by its owner.</p>
        <label className="stack">
          <span>Passphrase</span>
          <input type="password" autoComplete="current-password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} aria-describedby={error ? 'login-error' : undefined} />
        </label>
        {error && <p id="login-error" className="warn" role="alert">{error}</p>}
        <button type="submit" disabled={busy || !pass}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="hint">You stay signed in on this device for 30 days of use. Your NanoGPT key never leaves the server.</p>
      </form>
    </main>
  );
}
