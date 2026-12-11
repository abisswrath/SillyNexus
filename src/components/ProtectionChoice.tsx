import { useState, useSyncExternalStore } from 'react';
import { masterVault } from '../core/masterVault.ts';
import { NewPasswordFields, secretValid, type NewSecret } from './VaultDialog.tsx';
import { UnlockDialog } from './VaultFlows.tsx';

export type SecretDraft = NewSecret & { confirm: string };
export type ProtectionMode = 'master' | 'password' | 'local';

export function initialProtectionMode(masterUnlocked: boolean, encryptByDefault = false): ProtectionMode {
  if (masterUnlocked) return 'master';
  return encryptByDefault ? 'password' : 'local';
}

export function protectionReady(mode: ProtectionMode, masterUnlocked: boolean, secret: SecretDraft): boolean {
  if (mode === 'local') return true;
  if (mode === 'master') return masterUnlocked;
  return secretValid(secret);
}

/**
 * Shared optional-encryption selector for creating or importing stories:
 * - No password (default — opens in 1 click, synced to server for multi-device play)
 * - Master Vault (default when unlocked, or unlock inline when configured & locked)
 * - Story password (optional per-story AES-256-GCM encryption)
 */
export function ProtectionChoice({
  mode,
  onModeChange,
  secret,
  onSecretChange,
  secure = true,
  remoteOn = true,
  showRecovery = true,
  disabled = false,
}: {
  mode: ProtectionMode;
  onModeChange: (m: ProtectionMode) => void;
  secret: SecretDraft;
  onSecretChange: (s: SecretDraft) => void;
  secure?: boolean;
  remoteOn?: boolean;
  showRecovery?: boolean;
  disabled?: boolean;
}) {
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const [unlocking, setUnlocking] = useState(false);

  return (
    <div className="stack tight">
      <fieldset className="choice-field protection-choice" disabled={disabled}>
        <legend>Story protection (optional)</legend>
        <div className="choice-options">
          <label className={mode === 'local' ? 'selected' : ''}>
            <input type="radio" checked={mode === 'local'} onChange={() => onModeChange('local')} />
            No password{remoteOn ? ' (synced)' : ''}
          </label>
          {secure && master.unlocked && (
            <label className={mode === 'master' ? 'selected' : ''}>
              <input type="radio" checked={mode === 'master'} onChange={() => onModeChange('master')} />
              Master Vault
            </label>
          )}
          <label className={mode === 'password' ? 'selected' : ''}>
            <input type="radio" checked={mode === 'password'} disabled={!secure} onChange={() => onModeChange('password')} />
            Story password
          </label>
        </div>
      </fieldset>

      {secure && master.configured && !master.unlocked && (
        <div className="row tight wrap" style={{ alignItems: 'center' }}>
          <span className="hint" style={{ flex: '1 1 200px' }}>
            Your Master Vault is locked. Unlock it to save under one vault password.
          </span>
          <button type="button" className="ghost small-btn" disabled={disabled} onClick={() => setUnlocking(true)}>
            Unlock Master Vault…
          </button>
        </div>
      )}

      {mode === 'master' && master.unlocked && (
        <p className="hint">Encrypted with a unique 256-bit key saved inside your Master Vault. Opens in 1 click while the vault is unlocked.</p>
      )}
      {mode === 'local' && (
        <p className="hint">
          {remoteOn
            ? 'No password needed — saved on this device and synced to your SillyNexus server so all your devices see it. You can encrypt it anytime from Library → More.'
            : 'No password needed — saved in this browser and synced once connected to your SillyNexus server. You can encrypt it anytime from Library → More.'}
        </p>
      )}
      {mode === 'password' && (
        <NewPasswordFields value={secret} onChange={onSecretChange} showRecovery={showRecovery} />
      )}

      {unlocking && (
        <UnlockDialog
          title="Master Vault"
          onClose={() => setUnlocking(false)}
          onSubmit={async (sec, kind) => {
            try {
              await masterVault.unlock(sec, kind);
              setUnlocking(false);
              onModeChange('master');
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not unlock the Master Vault.';
            }
          }}
        />
      )}
    </div>
  );
}
