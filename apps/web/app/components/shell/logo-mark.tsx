// The mark: two offset sheets, the original and its carbon copy ("Durchschlag"). The back sheet is an
// outline, the front one is filled with the accent. Decorative; the wordmark next to it carries the name.

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 28"
      width="28"
      height="28"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <rect
        x="2.75"
        y="2.75"
        width="16.5"
        height="20.5"
        rx="3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        opacity="0.6"
      />
      <rect x="8.5" y="5.5" width="17" height="21" rx="3" fill="var(--accent)" />
      <path
        d="M12 11.5h10M12 15h10M12 18.5h6"
        stroke="var(--text-on-accent)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
