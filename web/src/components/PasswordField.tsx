import { useState } from 'react';

interface Props {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** 'current-password' on login, 'new-password' when choosing one (password managers use this). */
  autoComplete: 'current-password' | 'new-password';
  hint?: string | null;
}

/** Password input with a Show/Hide toggle (typing on a phone is error-prone). */
export function PasswordField({ label, value, onChange, autoComplete, hint }: Props) {
  const [shown, setShown] = useState(false);
  return (
    <label className="acct-field">
      <span>{label}</span>
      <span className="pw-field">
        <input
          className="text-input"
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={128}
          aria-label={label}
        />
        <button type="button" className="linkbtn pw-field__toggle" onClick={() => setShown((s) => !s)} aria-pressed={shown}>
          {shown ? 'Hide' : 'Show'}
        </button>
      </span>
      {hint && <span className="acct-field__hint">{hint}</span>}
    </label>
  );
}

export function UsernameField({ value, onChange, hint, autoComplete = 'username' }: { value: string; onChange: (v: string) => void; hint?: string | null; autoComplete?: string }) {
  return (
    <label className="acct-field">
      <span>Username</span>
      <input
        className="text-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={30}
        placeholder="e.g. ema.savi"
        aria-label="Username"
      />
      {hint && <span className="acct-field__hint">{hint}</span>}
    </label>
  );
}
