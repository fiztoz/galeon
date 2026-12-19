import { cloneElement, createContext, isValidElement, useContext, type ReactElement, type ReactNode } from 'react';

/**
 * The connection form's layout vocabulary, matching the S3 form (DESIGN.md):
 * titled sections, sentence-case labels, help text under the field, and the
 * field's own error right under it.
 */

/** Field id → error message, set by the form on a failed Connect. */
export const FieldErrorsContext = createContext<Record<string, string>>({});

export function FormSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="connection-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="connection-section-title">{title}</h2>
      {children}
    </section>
  );
}

type FieldControlProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
};

/**
 * One labelled control. `children` is the control itself (or a row holding
 * it, with `controlId` naming the control); its id ties the label, the help
 * text and the error together, and an error marks the control invalid.
 */
export function FormField({
  label,
  optional,
  hint,
  full,
  controlId,
  children,
}: {
  label: ReactNode;
  optional?: boolean;
  hint?: ReactNode;
  /** Span both grid columns. */
  full?: boolean;
  /** The control's id when `children` is a wrapper rather than the control. */
  controlId?: string;
  children: ReactElement<FieldControlProps>;
}) {
  const errors = useContext(FieldErrorsContext);
  const id = controlId ?? children.props.id ?? '';
  const error = id ? errors[id] : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  const wire = (control: ReactElement<FieldControlProps>) =>
    cloneElement(control, { 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined });

  return (
    <div className={full ? 'connection-grid-full' : undefined}>
      <label htmlFor={id} className="connection-label">
        {label}
        {optional && <span>optional</span>}
      </label>
      {controlId ? wireById(children, controlId, wire) : wire(children)}
      {error && (
        <p id={errorId} className="mt-1.5 text-xs text-status-danger">{error}</p>
      )}
      {hint && <p id={hintId} className="connection-help">{hint}</p>}
    </div>
  );
}

/** Find the control with `id` inside a wrapper row and wire it. */
function wireById(
  node: ReactElement<{ children?: ReactNode; id?: string }>,
  id: string,
  wire: (control: ReactElement<FieldControlProps>) => ReactElement,
): ReactElement {
  if (node.props.id === id) return wire(node as ReactElement<FieldControlProps>);
  const children = node.props.children;
  if (children === undefined) return node;
  const mapped = (Array.isArray(children) ? children : [children]).map((child) =>
    isValidElement<{ children?: ReactNode; id?: string }>(child) ? wireById(child, id, wire) : child,
  );
  return cloneElement(node, {}, ...mapped);
}
