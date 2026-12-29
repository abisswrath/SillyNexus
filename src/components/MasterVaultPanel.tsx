import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { characterLibrary, type CharacterLibraryController } from '../core/characterLibrary.ts';
import { masterVault, type MasterVaultController } from '../core/masterVault.ts';
import { ChangePasswordDialog, ConfirmDialog, SetPasswordDialog, UnlockDialog } from './VaultFlows.tsx';
import './MasterVault.css';

type Dialog = 'setup' | 'unlock' | 'change' | 'remove' | 'decrypt-all' | 'recover-conflict' | 'discard-conflict' | null;

export function MasterVaultBanner({
  vault = masterVault,
  library = characterLibrary,
  secure,
  remoteOn,
  busy,
  onLockAll,
  showRecoveryKey,
  linkedStoryCount,
  localStoryCount = 0,
  onProtectAllLocal,
  onDecryptAllVault,
}: {
  vault?: MasterVaultController;
  library?: CharacterLibraryController;
  secure: boolean;
  remoteOn: boolean;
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
  const hasConflictBackup = vault.hasConflictBackup();
  const effectiveLinkedCount = linkedStoryCount ?? snap.storyCount;
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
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
              ? 'Stories need no password by default. Protect them with one password for end-to-end encryption.'
              : snap.unlocked
                ? 'Vault stories open in 1 click with automatic 256-bit keys. Re-locks when you close this tab or click Lock vault.'
                : 'Unlock once (or click any locked story) to open your encrypted stories without individual passwords.'}
          </p>
          {hasConflictBackup && (
            <div className="warn stack tight" role="alert" data-testid="mv-conflict-backup">
              <p style={{ margin: 0 }}>
                <strong>Backed-up Master Vault keys found on this device.</strong> A password rotation or sync conflict on another device replaced your Master Vault envelope, so SillyNexus kept an encrypted backup of this device’s previous keys.
                {!snap.unlocked && ' Unlock your Master Vault first to recover and merge those keys.'}
              </p>
              <div className="row tight wrap">
                <button
                  type="button"
                  disabled={disabled || !snap.unlocked}
                  onClick={() => setDialog('recover-conflict')}
                >
                  Recover backed-up keys…
                </button>
                <button
                  type="button"
                  className="ghost danger"
                  disabled={disabled}
                  onClick={() => setDialog('discard-conflict')}
                >
                  Discard backup…
                </button>
              </div>
            </div>
          )}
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
                    void onProtectAllLocal().catch((e) => {
                      if (mountedRef.current) setNotice(e instanceof Error ? e.message : 'Could not encrypt local stories.');
                    }).finally(() => {
                      if (mountedRef.current) setAdopting(false);
                    });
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
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() => {
                  void onLockAll().catch((e) => {
                    if (mountedRef.current) setNotice(e instanceof Error ? e.message : 'Could not lock the Master Vault.');
                  });
                }}
              >
                🔒 Lock vault
              </button>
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
              if (mountedRef.current) {
                setDialog(null);
                setNotice('Master Vault created and unlocked for this session.');
              }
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
              if (mountedRef.current) {
                setDialog(null);
                setNotice(null);
              }
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not unlock the Master Vault.';
            }
          }}
        />
      )}

      {dialog === 'recover-conflict' && (
        <UnlockDialog
          title="Backed-up Master Vault keys"
          intro="Enter the previous Master Vault password (or recovery key) that encrypted this device’s conflict backup. Any missing or newer story and preset keys will be merged into your unlocked Master Vault."
          onClose={() => setDialog(null)}
          onSubmit={async (secret, kind) => {
            try {
              const res = await vault.mergeConflictBackup(secret, kind);
              if (mountedRef.current) {
                setDialog(null);
                setNotice(
                  res.mergedStories > 0
                    ? `Recovered and merged ${res.mergedStories} ${res.mergedStories === 1 ? 'story key' : 'story keys'} from the conflict backup.`
                    : 'Conflict backup decrypted and checked — all keys were already up to date.',
                );
              }
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not decrypt the backed-up Master Vault keys.';
            }
          }}
        />
      )}

      {dialog === 'discard-conflict' && (
        <ConfirmDialog
          title="Discard backed-up Master Vault keys?"
          danger
          confirmLabel="Discard backup"
          body={
            <div className="stack">
              <p className="warn">
                This permanently removes the local conflict backup envelope from this browser. Any story keys that existed only in this backup will no longer be recoverable from it.
              </p>
              <p className="hint">Only discard the backup if you have already recovered your keys or know no story keys were lost.</p>
            </div>
          }
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            try {
              vault.discardConflictBackup();
              if (mountedRef.current) {
                setDialog(null);
                setNotice('Discarded the local Master Vault conflict backup.');
              }
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not discard the conflict backup.';
            }
          }}
        />
      )}

      {dialog === 'change' && (
        <ChangePasswordDialog
          title="Master Vault"
          hint="Changing your Master Vault password rotates the underlying data key. If you had a recovery key, a NEW recovery key will be generated and the old one will no longer work."
          onClose={() => setDialog(null)}
          onSubmit={async (current, next, kind) => {
            try {
              const res = await vault.changePassword(current, next, kind);
              if (mountedRef.current) {
                setDialog(null);
                setNotice(
                  res.recoveryKey
                    ? 'Master Vault password updated and data key rotated. Save your NEW recovery key — the old recovery key no longer works.'
                    : 'Master Vault password updated and data key rotated.',
                );
              }
              if (res.recoveryKey) {
                showRecoveryKey(res.recoveryKey, 'Your Master Vault data key was rotated. Save this NEW recovery key — the old one no longer works.');
              }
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
            if (!err && mountedRef.current) {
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
              <p className="hint">Tip: open any story and use Library → More → Change password to set an individual password before disabling.</p>
              <p>Your Character Library is kept, and no longer needs a password.</p>
            </div>
          }
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            try {
              await library.leaveVault(remoteOn);
              vault.removeVault();
              if (mountedRef.current) {
                setDialog(null);
                setNotice('Master Vault disabled.');
              }
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not disable the Master Vault.';
            }
          }}
        />
      )}
    </>
  );
}
