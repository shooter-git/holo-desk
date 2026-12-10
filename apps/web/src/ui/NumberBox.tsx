import { useEffect, useState } from 'react';

/** A number typed in, committed on Enter or leaving the field. */
export function NumberBox({
  value,
  onCommit,
  label,
  unit,
  width = 58,
  min,
  max,
}: {
  value: number;
  onCommit: (v: number) => void;
  label: string;
  unit: string;
  width?: number;
  min: number;
  max: number;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const done = () => {
    const v = Number(text);
    if (Number.isFinite(v) && v !== value) onCommit(Math.max(min, Math.min(max, v)));
    else setText(String(value));
  };
  return (
    <label className="hstack number-box" title={label}>
      <span className="label">{label}</span>
      <input
        className="input mono"
        inputMode="decimal"
        aria-label={label}
        value={text}
        style={{ width }}
        onChange={(e) => setText(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            setText(String(value));
            e.currentTarget.blur();
          }
          e.stopPropagation();
        }}
      />
      <span className="muted">{unit}</span>
    </label>
  );
}
