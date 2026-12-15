// The design system's segmented control: one active view at a time, each a pressed/unpressed button.
export function Segment<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="sp-segment" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" className="sp-button sp-ghost sp-sm" aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
