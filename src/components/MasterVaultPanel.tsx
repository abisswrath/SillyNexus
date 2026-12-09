import { useState, useSyncExternalStore } from 'react';
import { masterVault, type MasterVaultController } from '../core/masterVault.ts';
import { ChangePasswordDialog, ConfirmDialog, SetPasswordDialog, UnlockDialog } from './VaultFlows.tsx';
import './MasterVault.css';

type Dialog = 'setup' | 'unlock' | 'change' | 'remove' | null;

export function MasterVaultBanner({
  vault = masterVault,
  secure,
  busy,
  onLockAll,
  showRecoveryKey,
}: {
  vault?: MasterVaultController;
  secure: boolean;
  busy: boolean;
  onLockAll: () => Promise<void>;
  showRecoveryKey: (key: string, label: string) => void;
}) {
  const snap = useSyncExternalStore(vault.subscribe, vault.getSnapshot);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const disabled = !secure || busy;

  return (
    <>
      <section className={`mv-banner${snap.unlocked ? ' unlocked' : ''}`} aria-label="Master Vault">
        <div className="mv-info">
          <span className="mv-title">
            <span className="mv-dot" aria-hidden="true" />
            {!snap.configured
              ? 'Master Vault (optional)'
              : snap.unlocked
                ? 'Master Vault unlocked'
                : 'Master Vault locked'}
            {snap.unlocked && <span className="mv-badge">{snap.storyCount} {snap.storyCount === 1 ? 'story' : 'stories'} linked</span>}
          </span>
          <p className="mv-sub">
            {!snap.configured
              ? 'Protect every story with one master password. Each story stays individually encrypted (Argon2id + AES-256-GCM) inside your encrypted keyring.'
              : snap.unlocked
                ? 'Open linked stories in 1 click and create new stories with automatic 256-bit encryption keys. Everything re-locks when you close this tab or click Lock vault.'
                : 'Unlock once to open all linked stories without typing individual passwords.'}
          </p>
          {notice && <p className="hint" role="status">{notice}</p>}
        </div>
        <div className="mv-actions">
          {!snap.configured ? (
            <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog('setup')}>Set up Master Vault…</button>
          ) : !snap.unlocked ? (
            <button type="button" disabled={disabled} onClick={() => setDialog('unlock')}>Unlock Master Vault</button>
          ) : (
            <>
              <button type="button" className="ghost" disabled={busy} onClick={() => void onLockAll()}>🔒 Lock vault</button>
              <button type="button" className="ghost" disabled={disabled} onClick={() => setDialog('change')}>Change password</button>
              <button type="button" className="ghost danger" disabled={disabled} onClick={() => setDialog('remove')}>Disable…</button>
            </>
          )}
        </div>
      </section>

      {dialog === 'setup' && (
        <SetPasswordDialog
          title="Set up Master Vault"
          intro="Choose one strong master password (and an optional recovery key). Your Master Vault is an encrypted keyring synced only as ciphertext; every story keeps its own independent AES-256-GCM encryption."
          submitLabel="Create & unlock Master Vault"
          onClose={() => setDialog(null)}
          onSubmit={async (pw, recovery) => {
            try {
              const res = await vault.setup(pw, recovery);
              setDialog(null);
              setNotice('Master Vault created and unlocked for this session.');
              if (res.recoveryKey) showRecoveryKey(res.recoveryKey, 'It unlocks your Master Vault keyring.');
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not create the Master Vault.';
            }
          }}
        />
      )}

      {dialog === 'unlock' && (
        <UnlockDialog
          title="Master Vault"
          onClose={() => setDialog(null)}
          onSubmit={async (secret, kind) => {
            try {
              await vault.unlock(secret, kind);
              setDialog(null);
              setNotice(null);
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not unlock the Master Vault.';
            }
          }}
        />
      )}

      {dialog === 'change' && (
        <ChangePasswordDialog
          title="Master Vault"
          onClose={() => setDialog(null)}
          onSubmit={async (current, next, kind) => {
            try {
              await vault.changePassword(current, next, kind);
              setDialog(null);
              setNotice('Master Vault password updated.');
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not change the Master Vault password.';
            }
          }}
        />
      )}

      {dialog === 'remove' && (
        <ConfirmDialog
          title="Disable Master Vault?"
          danger
          confirmLabel="Disable Master Vault"
          body={
            <div className="stack">
              <p className="warn">
                This deletes the encrypted Master Vault keyring. Your encrypted stories are NOT deleted, but any story created with an automatic Master Vault key will become impossible to open unless you changed its individual password first.
              </p>
              <p className="hint">Tip: open any story and use Stories → More → Change password to set an individual password before disabling.</p>
            </div>
          }
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            vault.removeVault();
            setDialog(null);
            setNotice('Master Vault disabled.');
            return null;
          }}
        />
      )}
    </>
  );
}
