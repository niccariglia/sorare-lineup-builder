/** Gimme5 logo: five-card lineup mark (front card with the 5, gold captain dot) + wordmark. */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
        <defs>
          <linearGradient id="g5bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#1fb86a" />
            <stop offset="1" stopColor="#0b3d2e" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="15" fill="url(#g5bg)" />
        <rect x="13" y="13" width="26" height="38" rx="5" fill="#fff" fillOpacity="0.22" transform="rotate(-14 26 32)" />
        <rect x="25" y="13" width="26" height="38" rx="5" fill="#fff" fillOpacity="0.22" transform="rotate(14 38 32)" />
        <rect x="19" y="11" width="26" height="42" rx="5" fill="#fff" />
        <path
          d="M38.5 19.5H27.8l-1.3 10.2c1.4-1 3-1.5 4.6-1.5 4.3 0 7.2 3 7.2 7.2 0 4.6-3.3 7.6-7.9 7.6-3.4 0-6.1-1.6-7.1-4.3l3.4-1.6c.6 1.4 2 2.2 3.6 2.2 2.3 0 3.9-1.6 3.9-3.9 0-2.2-1.5-3.7-3.8-3.7-1.4 0-2.6.5-3.4 1.4l-3.4-.6 2-15.1h13z"
          fill="#0b3d2e"
        />
        <circle cx="46" cy="14" r="6.5" fill="#e8b923" stroke="#0b3d2e" strokeWidth="2" />
      </svg>
      <span className="wordmark">
        Gimme<b>5</b>
      </span>
    </span>
  );
}
