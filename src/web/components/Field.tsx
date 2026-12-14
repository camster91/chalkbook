import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';

// A visible label for one control, an optional hint, and an error tied to the control with
// aria-describedby and aria-invalid (the design system's sp-field pattern). The hint is not part
// of the label, so the control's name stays short.
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  children: ReactElement<Record<string, unknown>>;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="sp-field">
      <label htmlFor={id}>{label}</label>
      {hint && <small id={hintId}>{hint}</small>}
      {cloneElement(children, { id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {error && (
        <small className="sp-error" id={errorId}>
          {error}
        </small>
      )}
    </div>
  );
}
