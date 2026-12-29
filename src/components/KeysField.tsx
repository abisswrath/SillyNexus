import { useEffect, useRef, useState } from 'react';
import { cleanKeys } from '../core/lore.ts';
import { Field } from './common.tsx';

/** Comma-separated trigger words. The typed text stays as is while editing; the cleaned list is saved. */
export function KeysField({
  label,
  hint,
  placeholder,
  keys,
  onChange,
}: {
  label: string;
  hint?: string;
  placeholder: string;
  keys: string[];
  onChange: (keys: string[]) => void;
}) {
  const joined = keys.join(', ');
  const [draft, setDraft] = useState(joined);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(joined);
  }, [joined]);
  return (
    <Field label={label} hint={hint}>
      <input
        value={draft}
        placeholder={placeholder}
        onFocus={() => { focused.current = true; }}
        onChange={(ev) => { setDraft(ev.target.value); onChange(cleanKeys(ev.target.value)); }}
        onBlur={() => { focused.current = false; setDraft(cleanKeys(draft).join(', ')); }}
      />
    </Field>
  );
}
