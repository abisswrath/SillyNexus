import { useEffect } from 'react';
import { planName } from '../core/openCode.ts';
import type { OpenCodeAccountState } from './useOpenCodeAccount.ts';
import './OpenCodeAccount.css';

/** Connects an OpenCode account without an API key. The server waits for the approval, so this can be closed meanwhile. */
export function OpenCodeAccount({ go, account }: { go: boolean; account: OpenCodeAccountState }) {
  const { info, busy, note, open } = account;
  useEffect(open, [open]);
  const disconnect = () => { if (window.confirm('Disconnect this OpenCode account from SillyNexus?')) account.disconnect(); };

  if (!info) return info === undefined ? <p className="hint" role="status">Checking your OpenCode account…</p> : null;
  const { signIn, connected } = info;
  const message = note ?? (info.problem ? { text: info.problem, warn: true } : null);
  return (
    <div className="oc-account stack" data-testid="opencode-account">
      {signIn ? (
        <>
          <ol>
            <li><a className="oc-open" href={signIn.url} target="_blank" rel="noreferrer">Open OpenCode</a> and sign in.</li>
            <li>Check that it shows this code: <strong className="oc-code">{signIn.code}</strong></li>
            <li>If it asks for a team, choose {go ? 'the workspace that has your Go or Go Plus subscription' : 'your workspace'}. Then approve.</li>
          </ol>
          <p className="hint">OpenCode calls SillyNexus an <strong>unknown app</strong>, because it only knows its own programs by name. Approve it only if the code is the same.</p>
          <div className="row tight">
            <span className="muted" role="status">Waiting for your approval… The code is valid for {Math.max(1, Math.ceil(signIn.expiresIn / 60_000))} min.</span>
            <button type="button" className="ghost small-btn" disabled={busy} onClick={account.cancel}>Cancel</button>
          </div>
        </>
      ) : connected ? (
        <>
          <p role="status"><strong>Connected{info.workspace ? `: ${info.workspace}` : ''}</strong>{info.plan && info.plan !== 'none' ? ` · ${planName(info.plan)}` : ''}{info.email && info.email !== info.workspace && <><br /><span className="muted">{info.email}</span></>}</p>
          {go && info.plan === 'none' && <p className="warn" role="alert">This workspace has no Go subscription. Choose another workspace, or change the provider to pay as you go.</p>}
          {info.manage && <div className="row tight">
            <button type="button" className="ghost small-btn" disabled={busy} onClick={account.start}>Use another account or workspace</button>
            <button type="button" className="ghost small-btn" disabled={busy} onClick={disconnect}>Disconnect</button>
          </div>}
        </>
      ) : (
        <>
          {info.ended && <p className="warn" role="alert">OpenCode ended the sign-in{info.workspace ? ` for ${info.workspace}` : ''}. Sign in again to go on using it.</p>}
          {info.manage
            ? <div className="row tight"><button type="button" disabled={busy} onClick={account.start}>{busy ? 'Asking OpenCode…' : 'Sign in with OpenCode'}</button></div>
            : <p className="hint">To connect an OpenCode account, open SillyNexus on the computer that runs it, or protect it with a passphrase first.</p>}
          <p className="hint">Uses your {go ? 'Go or Go Plus subscription' : 'OpenCode balance'} without an API key. SillyNexus can then act for you in the workspace you choose, and only uses that to list models, read your limits and write replies. The sign-in stays on the computer running SillyNexus.</p>
        </>
      )}
      {message && <p className={message.warn ? 'warn' : 'muted'} role={message.warn ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  );
}
