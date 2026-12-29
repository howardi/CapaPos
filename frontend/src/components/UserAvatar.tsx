import type { ReactNode } from 'react';
import { initials } from '../lib/utils';

interface UserAvatarProps {
  name?: string | null;
  avatarUrl?: string | null;
  /** Size and colour classes, e.g. `h-8 w-8 text-xs`. */
  className?: string;
  /** Painted over the circle, for an online dot or similar. */
  badge?: ReactNode;
}

/**
 * A person's face, or the letters they fall back to before uploading one. Kept to one component so
 * the sidebar, the top bar and the unlock tiles cannot drift into three different defaults.
 */
export function UserAvatar({ name, avatarUrl, className = 'h-8 w-8 text-xs', badge }: UserAvatarProps) {
  return (
    <span className={`relative flex shrink-0 items-center justify-center rounded-full bg-navy-700 font-bold text-emerald-300 ${className}`}>
      {avatarUrl ? (
        <img src={avatarUrl} alt="" className="h-full w-full rounded-full object-cover" />
      ) : (
        initials(name)
      )}
      {badge}
    </span>
  );
}
