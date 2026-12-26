interface UchPOSMarkProps {
  size?: number;
  monochrome?: boolean;
  className?: string;
}

export function UchPOSMark({ size = 32, monochrome = false, className }: UchPOSMarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      {/* viewfinder corner brackets */}
      <g stroke="currentColor" strokeWidth="5" strokeLinecap="round">
        <path d="M7 7v13M7 7h13" />
        <path d="M57 7v13M57 7h-13" />
        <path d="M7 57v-13M7 57h13" />
        <path d="M57 57v-13M57 57h-13" />
      </g>
      {/* U container */}
      <path d="M19 15v23a13 13 0 0 0 26 0V15" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />
      {/* lightning bolt + circuit node */}
      <g className={monochrome ? undefined : 'text-emerald-500'}>
        <polygon points="31,17 24,33 29.5,33 26.5,46 37,30 31.5,30" fill="currentColor" />
        <path d="M40 35h7" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="48.5" cy="35" r="3" stroke="currentColor" strokeWidth="2" />
        <circle cx="48.5" cy="35" r="1.2" fill="currentColor" />
      </g>
    </svg>
  );
}

interface BrandLogoProps {
  variant?: 'full' | 'compact' | 'icon';
  size?: number;
  monochrome?: boolean;
  subtitle?: string;
  className?: string;
}

export function BrandLogo({ variant = 'full', size, monochrome = false, subtitle, className }: BrandLogoProps) {
  const iconSize = size ?? (variant === 'full' ? 56 : variant === 'compact' ? 28 : 32);

  const wordmark = (
    <span className="font-bold tracking-tight text-slate-100">
      Uch<span className={monochrome ? undefined : 'text-emerald-500'}>POS</span>
    </span>
  );

  if (variant === 'icon') {
    return <UchPOSMark size={iconSize} monochrome={monochrome} className={className} />;
  }

  if (variant === 'compact') {
    return (
      <div className={`flex items-center gap-2.5 ${className ?? ''}`}>
        <UchPOSMark size={iconSize} monochrome={monochrome} className="shrink-0" />
        <span className="text-sm leading-none">{wordmark}</span>
      </div>
    );
  }

  return (
    <div className={`flex flex-col items-center gap-3 ${className ?? ''}`}>
      <UchPOSMark size={iconSize} monochrome={monochrome} />
      <span className="text-2xl leading-none">{wordmark}</span>
      {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
    </div>
  );
}
