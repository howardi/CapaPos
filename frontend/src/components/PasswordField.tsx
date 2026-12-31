import { forwardRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface PasswordFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Drawn at the left edge of the field, the way the surrounding inputs do it. */
  icon?: LucideIcon;
  /** What the toggle announces. A PIN pad says "Show PIN"; every password field keeps the default. */
  secretLabel?: string;
}

/**
 * Every secret this app asks for arrives through here, because a password field without a reveal
 * toggle is a support call: staff unlock a till by typing over a mask they cannot check.
 *
 * The button is `type="button"` so it never submits the form it sits inside, and it stays outside the
 * input's labelling so the accessible name of the field is still just the label above it.
 */
export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(function PasswordField(
  { icon: Icon, secretLabel = 'password', className = '', ...input },
  ref,
) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      {Icon && <Icon className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />}
      <input
        {...input}
        ref={ref}
        type={shown ? 'text' : 'password'}
        className={`input ${Icon ? 'pl-9' : ''} pr-11 ${className}`}
      />
      <button
        type="button"
        onClick={() => setShown((value) => !value)}
        aria-label={shown ? `Hide ${secretLabel}` : `Show ${secretLabel}`}
        aria-pressed={shown}
        title={shown ? `Hide ${secretLabel}` : `Show ${secretLabel}`}
        className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-slate-500 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
      >
        {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
});
