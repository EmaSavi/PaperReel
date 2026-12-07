import { useId, useState, type KeyboardEvent } from 'react';
import { cleanTerms } from '../filters';

interface Props {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  tone?: 'include' | 'exclude' | 'neutral';
}

/** Chips with a text input: Enter / comma / blur adds, Backspace on empty removes the last. */
export function ChipsInput({ label, values, onChange, placeholder, tone = 'neutral' }: Props) {
  const [text, setText] = useState('');
  const id = useId();

  const commit = (raw: string) => {
    const parts = raw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length) onChange(cleanTerms([...values, ...parts]));
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commit(text);
    } else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
  };

  return (
    <div className={`tags tags--${tone}`}>
      <ul className="tags__list" aria-label={label}>
        {values.map((v) => (
          <li key={v} className="tags__chip">
            <span>{v}</span>
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <input
        id={id}
        className="tags__input"
        type="text"
        value={text}
        placeholder={placeholder}
        aria-label={label}
        enterKeyHint="done"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => (e.target.value.includes(',') ? commit(e.target.value) : setText(e.target.value))}
        onKeyDown={onKey}
        onBlur={() => text.trim() && commit(text)}
      />
    </div>
  );
}
