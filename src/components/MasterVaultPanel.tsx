import { useState, useSyncExternalStore } from 'react';
import { masterVault, type MasterVaultController } from '../core/masterVault.ts';
import { ChangePasswordDialog, ConfirmDialog, SetPasswordDialog, UnlockDialog } from './VaultFlows.tsx';
import './MasterVault.css';

type Dialog = 'setup' | 'unlock' | 'change' | 'remove' | 'decrypt-all' | null;

export function MasterVaultBanner({
  vault = masterVault,
  secure,
  busy,
  onLockAll,
  showRecoveryKey,
  linkedStoryCount,
  localStoryCount = 0,
  onProtectAllLocal,
  onDecryptAllVault,
}: {
  vault?: MasterVaultController;
  secure: boolean;
  busy: boolean;
  onLockAll: () => Promise<void>;
  showRecoveryKey: (key: string, label: string) => void;
  /** Actual count of existing encrypted stories in the library that are linked to Master Vault (avoids showing deleted ghosts). */
  linkedStoryCount?: number;
  localStoryCount?: number;
  onProtectAllLocal?: () => Promise<void>;
  onDecryptAllVault?: () => Promise<string | null>;
}) {
  const snap = useSyncExternalStore(vault.subscribe, vault.getSnapshot);
  const effectiveLinkedCount = linkedStoryCount ?? snap.storyCount;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);
  const disabled = !secure || busy;

  return (
    <>
      <section className={`mv-banner${snap.unlocked ? ' unlocked' : ''}${!snap.configured ? ' mv-compact' : ''}`} aria-label="Master Vault">
        <div className="mv-info">
          <span className="mv-title">
            <span className="mv-dot" aria-hidden="true" />
            {!snap.configured
              ? 'Optional encryption (Master Vault)'
              : snap.unlocked
                ? 'Master Vault unlocked'
                : 'Master Vault locked'}
            {snap.unlocked && <span className="mv-badge">{effectiveLinkedCount} {effectiveLinkedCount === 1 ? 'story' : 'stories'} linked</span>}
          </span>
          <p className="mv-sub">
            {!snap.configured
              ? 'Stories work without passwords by default and sync to your server. Set up Master Vault only if you want end-to-end AES-256-GCM encryption under one password.'
              : snap.unlocked
                ? 'Vault stories open in 1 click with automatic 256-bit keys. Re-locks when you close this tab or click Lock vault.'
                : 'Unlock once (or click any locked story) to open your encrypted stories without individual passwords.'}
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
              {localStoryCount > 0 && onProtectAllLocal && (
                <button
                  type="button"
                  disabled={disabled || adopting}
                  onClick={() => {
                    setAdopting(true);
                    setNotice(null);
                    void onProtectAllLocal().finally(() => setAdopting(false));
                  }}
                >
                  {adopting ? 'Encrypting…' : `Encrypt ${localStoryCount} ${localStoryCount === 1 ? 'story' : 'stories'} into Vault`}
                </button>
              )}
              {effectiveLinkedCount > 0 && onDecryptAllVault && (
                <button type="button" className="ghost" disabled={disabled || adopting} onClick={() => setDialog('decrypt-all')}>
                  Convert vault stories to passwordless…
                </button>
              )}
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

      {dialog === 'decrypt-all' && onDecryptAllVault && (
        <ConfirmDialog
          title="Convert all Master Vault stories to passwordless?"
          confirmLabel="Convert to passwordless"
          body={
            <div className="stack">
              <p>
                Every encrypted story linked to your Master Vault (along with all its images) will be decrypted, saved as a regular passwordless story synced to your server, and its encrypted copy will be removed.
              </p>
              <p className="hint">Stories will open in 1 click on all your devices without any password. You can re-encrypt any story later from Library → More.</p>
            </div>
          }
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const err = await onDecryptAllVault();
            if (!err) {
              setDialog(null);
              setNotice('Converted linked vault stories to passwordless storage.');
            }
            return err;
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
