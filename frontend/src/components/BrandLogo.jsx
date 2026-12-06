export default function BrandLogo({ className = "" }) {
  return (
    <svg
      className={`brand-logo ${className}`.trim()}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="3" width="42" height="42" rx="14" fill="#3b5bdb" />
      <path d="M17 20v-2a7 7 0 0 1 14 0v2" stroke="white" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M14.5 22.5a9.5 9.5 0 0 1 19 0v3a9.5 9.5 0 0 1-19 0v-3Z" stroke="white" strokeWidth="2.5" />
      <path d="m19.5 34 3.2 3.2 6.8-7" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
