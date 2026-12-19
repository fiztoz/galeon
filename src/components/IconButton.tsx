import type { ButtonHTMLAttributes, ReactNode } from 'react';

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> & {
  /** What the button does. Required: it is the button's only accessible name. */
  label: string;
  /** Tooltip text; defaults to `label`. */
  tooltip?: string;
  children: ReactNode;
};

/**
 * A button that shows only an icon. The label is required so every icon
 * button has a name for screen readers, and it doubles as the tooltip.
 * Defaults to `type="button"` so it never submits a surrounding form.
 */
export function IconButton({ label, tooltip, type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={tooltip ?? label} {...rest}>
      {children}
    </button>
  );
}
