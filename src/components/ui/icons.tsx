// Shared inline SVG icons (no emojis in UI). Stroke style, currentColor.
import type { ReactNode } from 'react'

function base(children: ReactNode, className = 'w-[18px] h-[18px]') {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const IconMap = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z" />
      <path d="M9 4v14M15 6v14" />
    </>,
    className,
  )

export const IconDashboard = ({ className }: { className?: string }) =>
  base(
    <>
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </>,
    className,
  )

export const IconCalendar = ({ className }: { className?: string }) =>
  base(
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </>,
    className,
  )

export const IconPlug = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M9 2v6M15 2v6" />
      <path d="M6 8h12v3a6 6 0 0 1-12 0V8z" />
      <path d="M12 17v5" />
    </>,
    className,
  )

export const IconShield = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6l7-3z" />
      <path d="m9 12 2 2 4-4" />
    </>,
    className,
  )

export const IconPin = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.6" />
    </>,
    className,
  )

export const IconBolt = ({ className = 'w-4 h-4' }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z" />
  </svg>
)

export const IconCheck = ({ className }: { className?: string }) =>
  base(<path d="m4.5 12.5 5 5 10-11" />, className)

export const IconX = ({ className }: { className?: string }) =>
  base(<path d="M6 6l12 12M18 6L6 18" />, className)

export const IconRefresh = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20 3v4h-4" />
    </>,
    className,
  )

export const IconClock = ({ className }: { className?: string }) =>
  base(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>,
    className,
  )

export const IconAlert = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M12 3 2.5 20h19L12 3z" />
      <path d="M12 10v4M12 17.5v.5" />
    </>,
    className,
  )

export const IconSearch = ({ className }: { className?: string }) =>
  base(
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.8-3.8" />
    </>,
    className,
  )

export const IconEye = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>,
    className,
  )

export const IconEyeOff = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M3 3l18 18" />
      <path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a17.6 17.6 0 0 1-2.7 3.4M6.6 6.9C3.9 8.8 2.5 12 2.5 12S6 19 12 19c1.5 0 2.9-.4 4.1-1" />
    </>,
    className,
  )

export const IconSignOut = ({ className }: { className?: string }) =>
  base(
    <>
      <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3" />
      <path d="m16 17 5-5-5-5M21 12H9" />
    </>,
    className,
  )
