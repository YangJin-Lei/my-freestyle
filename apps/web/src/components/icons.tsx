import type { ReactNode } from "react";

export interface IconProps {
  name: string;
  size?: number;
}

const ICONS: Record<string, ReactNode> = {
  apparel: (
    <>
      <path d="M8 4 5 5.5 3.5 9 6 10.5V20h12v-9.5L20.5 9 19 5.5 16 4c0 1.7-1.8 3-4 3S8 5.7 8 4Z" />
      <path d="M8 4c0 1.7 1.8 3 4 3s4-1.3 4-3" />
    </>
  ),
  footwear: (
    <>
      <path d="M4 16.5c0-1.8 1.4-3 3.1-2.4l3.4 1.2 2.2-3c.5-.7 1.5-.9 2.2-.4l.4.3c.6.4 1.3.6 2 .6H20" />
      <path d="M4 16.5H20V19H4z" />
    </>
  ),
  hair: (
    <>
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="18" r="2.2" />
      <path d="m7.6 16.4 10.4-12.4M16.4 16.4 6 4" />
    </>
  ),
  outfit: (
    <>
      <path d="m12 3-9 4.5 9 4.5 9-4.5L12 3Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16.5 9 4.5 9-4.5" />
    </>
  ),
  saved: <path d="M6 3.5h12V21l-6-4-6 4V3.5Z" />,
  studio: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="3" />
      <circle cx="12" cy="10" r="2.2" />
      <path d="M8 17c.8-2 2.2-3 4-3s3.2 1 4 3" />
    </>
  ),
  profile: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </>
  ),
  top: (
    <path d="M9 4 6 5.5 4.5 9 7 10.5V20h10v-9.5L19.5 9 18 5.5 15 4c0 1.4-1.3 2.5-3 2.5S9 5.4 9 4Z" />
  ),
  dress: (
    <>
      <path d="M9 3h6l1 6 3 11H5L8 9l1-6Z" />
      <path d="M8 9h8" />
    </>
  ),
  outerwear: (
    <>
      <path d="M8 3h8l3 5v13H5V8l3-5Z" />
      <path d="M12 3v18M9 3l3 4 3-4" />
    </>
  ),
  pants: (
    <>
      <path d="M7 3h10l1 18h-5l-1-9-1 9H6L7 3Z" />
      <path d="M7 7h10" />
    </>
  ),
  belt: (
    <>
      <rect x="3" y="9.5" width="18" height="5" rx="1" />
      <rect x="10" y="8" width="4" height="8" rx="1" />
    </>
  ),
  bag: (
    <>
      <path d="M6 8h12l1.5 12h-15L6 8Z" />
      <path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </>
  ),
  glasses: (
    <>
      <circle cx="7" cy="14" r="3.5" />
      <circle cx="17" cy="14" r="3.5" />
      <path d="M10.5 14h3M3.5 14H2M20.5 14H22" />
    </>
  ),
  sunglasses: (
    <>
      <path d="M3 11h18" />
      <path d="M4.5 11c0 3.5 1 5 3 5s3-1.5 3-5M13.5 11c0 3.5 1 5 3 5s3-1.5 3-5" />
    </>
  ),
  necklace: (
    <>
      <path d="M5 4c0 6.5 3 10 7 10s7-3.5 7-10" />
      <circle cx="12" cy="17.5" r="2" />
    </>
  ),
  earrings: (
    <>
      <circle cx="7" cy="5.5" r="2" />
      <path d="M7 7.5v5" />
      <circle cx="7" cy="16" r="2" />
      <circle cx="17" cy="5.5" r="2" />
      <path d="M17 7.5v5" />
      <circle cx="17" cy="16" r="2" />
    </>
  ),
  bracelet: (
    <>
      <ellipse cx="12" cy="12" rx="7" ry="5" />
      <circle cx="19" cy="12" r="1.5" />
    </>
  ),
  ring: (
    <>
      <circle cx="12" cy="15" r="5" />
      <path d="M9 9.5 12 5l3 4.5" />
    </>
  ),
  watch: (
    <>
      <rect x="7" y="6" width="10" height="12" rx="2" />
      <path d="M9 6V3h6v3M9 18v3h6v-3M12 9v3l2 1" />
    </>
  ),
  hat: (
    <>
      <path d="M4 17h16" />
      <path d="M6.5 17c0-5 1.8-9 5.5-9s5.5 4 5.5 9" />
    </>
  ),
  scarf: (
    <>
      <path d="M7 4c0 4 10 4 10 8s-10 4-10 8" />
      <path d="M17 4c0 4-10 4-10 8s10 4 10 8" />
    </>
  ),
  accessory: (
    <>
      <path d="m12 3 7 6-7 12L5 9l7-6Z" />
      <path d="M5 9h14M12 3v18" />
    </>
  ),
};

function Icon({ name, size = 18 }: IconProps) {
  return (
    <svg
      className="nav-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name] ?? ICONS.accessory ?? null}
    </svg>
  );
}

export function NavIcon(props: IconProps) {
  return <Icon {...props} />;
}

export function CategoryIcon(props: IconProps) {
  return <Icon {...props} />;
}
