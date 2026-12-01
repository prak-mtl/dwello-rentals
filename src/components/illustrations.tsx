/**
 * Placeholder illustrations in a soft flat-3D style. Slot sizes match the designs;
 * swap the SVGs for final artwork without touching layouts.
 */
import { cn } from '@/lib/utils';

type P = { className?: string; size?: number };

/** Dwello mark (S01/S06): black notched shield with a white four-point spark. */
export function ShieldLogo({ className, size = 36 }: P) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={className} aria-hidden>
      <path d="M3 3.5h10.2L16 6l2.8-2.5H29v11.2C29 22.6 23.4 27.8 16 30 8.6 27.8 3 22.6 3 14.7V3.5Z" fill="#111" />
      <path d="M16 9.6c.75 4.3 1.95 5.5 6.25 6.25-4.3.75-5.5 1.95-6.25 6.25-.75-4.3-1.95-5.5-6.25-6.25 4.3-.75 5.5-1.95 6.25-6.25Z" fill="#fff" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return <span className={cn('font-serif text-[26px] font-bold tracking-tight text-ink', className)}>Dwello</span>;
}

/** Empty chat (S07) */
export function SnowGlobeHouse({ className, size = 160 }: P) {
  return (
    <svg viewBox="0 0 160 160" width={size} height={size} className={className} aria-hidden>
      <defs>
        <radialGradient id="sg-glass" cx="40%" cy="35%" r="70%"><stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#D6E4FF" /></radialGradient>
        <linearGradient id="sg-base" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#3B6FD1" /><stop offset="1" stopColor="#1C4592" /></linearGradient>
      </defs>
      <ellipse cx="80" cy="146" rx="46" ry="6" fill="#000" opacity=".08" />
      <path d="M40 124h80l-8 20H48z" fill="url(#sg-base)" />
      <circle cx="80" cy="76" r="54" fill="url(#sg-glass)" stroke="#B8CCF5" strokeWidth="2" />
      <ellipse cx="80" cy="112" rx="40" ry="8" fill="#fff" />
      <path d="M58 108V84l22-18 22 18v24z" fill="#F7C873" />
      <path d="M52 86l28-24 28 24" fill="none" stroke="#D9534F" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="73" y="92" width="14" height="16" rx="2" fill="#7A4E2D" />
      <rect x="62" y="88" width="8" height="8" rx="1.5" fill="#E9F1FF" /><rect x="90" y="88" width="8" height="8" rx="1.5" fill="#E9F1FF" />
      {[[50, 50], [104, 44], [70, 36], [112, 70], [46, 76], [92, 30]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="2.2" fill="#fff" />)}
      <path d="M48 52c4-14 16-24 30-26" stroke="#fff" strokeWidth="4" strokeLinecap="round" fill="none" opacity=".8" />
    </svg>
  );
}

/** Empty states (S14 mailbox) */
export function Mailbox({ className, size = 140 }: P) {
  return (
    <svg viewBox="0 0 140 140" width={size} height={size} className={className} aria-hidden>
      <ellipse cx="70" cy="128" rx="36" ry="5" fill="#000" opacity=".08" />
      <rect x="64" y="78" width="12" height="50" rx="3" fill="#8A5A3B" />
      <path d="M30 48a22 22 0 0 1 44 0v34H30z" fill="#2354B0" />
      <path d="M52 26h36a22 22 0 0 1 22 22v34H74V48a22 22 0 0 0-22-22z" fill="#3B6FD1" />
      <rect x="36" y="56" width="32" height="5" rx="2.5" fill="#1C4592" />
      <path d="M96 34v-16h18v10H100" fill="#D9534F" stroke="#D9534F" strokeWidth="3" strokeLinejoin="round" />
      <rect x="38" y="40" width="28" height="18" rx="2" fill="#fff" transform="rotate(-8 52 49)" />
      <path d="M40 42l12 8 12-9" stroke="#B8CCF5" strokeWidth="2" fill="none" transform="rotate(-8 52 49)" />
    </svg>
  );
}

function Person({ shirt, hair, accessory }: { shirt: string; hair: string; accessory: 'keys' | 'clipboard' }) {
  return (
    <g>
      <ellipse cx="60" cy="150" rx="34" ry="5" fill="#000" opacity=".08" />
      <rect x="44" y="112" width="12" height="36" rx="5" fill="#2B2F3A" /><rect x="64" y="112" width="12" height="36" rx="5" fill="#2B2F3A" />
      <path d="M36 74a24 24 0 0 1 48 0v44H36z" fill={shirt} />
      <circle cx="60" cy="44" r="18" fill="#E8B48F" />
      <path d="M42 42c0-14 10-20 18-20s18 6 18 18c-6-6-14-8-22-6-6 2-10 4-14 8z" fill={hair} />
      {accessory === 'keys'
        ? <g><circle cx="94" cy="92" r="7" fill="none" stroke="#F2B233" strokeWidth="3" /><path d="M94 99v12m0-6h5m-5 4h4" stroke="#F2B233" strokeWidth="3" /><path d="M82 84l8 6" stroke="#E8B48F" strokeWidth="8" strokeLinecap="round" /></g>
        : <g><rect x="84" y="78" width="22" height="28" rx="3" fill="#fff" stroke="#B8CCF5" strokeWidth="2" /><path d="M89 87h12M89 93h12M89 99h8" stroke="#2354B0" strokeWidth="2" /><path d="M80 90l6 0" stroke="#E8B48F" strokeWidth="8" strokeLinecap="round" /></g>}
    </g>
  );
}
/** Role picker (S16/S19) */
export function OwnerCharacter({ className, size = 120 }: P) {
  return <svg viewBox="0 0 120 160" width={size} height={size * 1.33} className={className} aria-hidden><Person shirt="#F7C873" hair="#3A2A20" accessory="keys" /></svg>;
}
export function AgentCharacter({ className, size = 120 }: P) {
  return <svg viewBox="0 0 120 160" width={size} height={size * 1.33} className={className} aria-hidden><Person shirt="#2354B0" hair="#1A1A1A" accessory="clipboard" /></svg>;
}

/** Decorative rail plant (S01, bottom-left of the app shell): teal agave in a white pot. */
export function PottedPlant({ className, size = 48 }: P) {
  return (
    <svg viewBox="0 0 76 88" width={size} height={size * (88 / 76)} className={className} aria-hidden>
      <defs>
        <linearGradient id="pp-pot" x1="0" x2="1"><stop offset="0" stopColor="#E9ECEF" /><stop offset=".45" stopColor="#FFFFFF" /><stop offset="1" stopColor="#CDD3D8" /></linearGradient>
        <linearGradient id="pp-leaf" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#5CC6D3" /><stop offset="1" stopColor="#1F7E93" /></linearGradient>
        <linearGradient id="pp-leaf2" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#3FAFC2" /><stop offset="1" stopColor="#145F73" /></linearGradient>
      </defs>
      <path d="M36 52C30 40 14 34 0 36c12 3 26 10 36 16Z" fill="url(#pp-leaf2)" />
      <path d="M40 52c6-12 20-20 36-20-12 4-26 12-36 20Z" fill="url(#pp-leaf2)" />
      <path d="M37 52C31 34 22 22 8 14c8 12 18 26 29 38Z" fill="url(#pp-leaf)" />
      <path d="M40 52c4-18 14-32 28-40-8 13-18 27-28 40Z" fill="url(#pp-leaf)" />
      <path d="M38 52c-3-16-2-34 4-50 1 17 0 34-4 50Z" fill="url(#pp-leaf)" />
      <path d="M38 52c-6-10-16-16-28-16 10 4 20 10 28 16Z" fill="#7AD3DC" opacity=".8" />
      <path d="M17 50h42l-4 34c-.3 2.3-2.2 4-4.6 4H25.6c-2.4 0-4.3-1.7-4.6-4L17 50Z" fill="url(#pp-pot)" />
      <ellipse cx="38" cy="50" rx="21" ry="3.5" fill="#DADFE3" />
    </svg>
  );
}

/** S26 "No blocked users": soft grey armchair on dark tapered legs. */
export function Armchair({ className, size = 128 }: P) {
  return (
    <svg viewBox="0 0 128 104" width={size} height={size * 104 / 128} className={className} aria-hidden>
      <defs>
        <linearGradient id="ac-back" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#D2D2D2" /><stop offset="1" stopColor="#BDBDBD" /></linearGradient>
        <linearGradient id="ac-seat" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#DADADA" /><stop offset="1" stopColor="#C4C4C4" /></linearGradient>
        <linearGradient id="ac-arm" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stopColor="#C9C9C9" /><stop offset="1" stopColor="#B3B3B3" /></linearGradient>
      </defs>
      <path d="M22 86 15 100M106 86l7 14" stroke="#222" strokeWidth="5" strokeLinecap="round" />
      <rect x="22" y="4" width="84" height="50" rx="6" fill="url(#ac-back)" />
      <rect x="6" y="34" width="22" height="50" rx="5" fill="url(#ac-arm)" />
      <rect x="100" y="34" width="22" height="50" rx="5" fill="url(#ac-arm)" />
      <rect x="24" y="50" width="80" height="20" rx="5" fill="url(#ac-seat)" />
      <rect x="22" y="68" width="84" height="18" rx="3" fill="#B8B8B8" />
      <path d="M26 69h76" stroke="#A8A8A8" strokeWidth="1.5" />
    </svg>
  );
}
