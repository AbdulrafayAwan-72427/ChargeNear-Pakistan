import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { plug } from '@lucasmarkes/hairline'
import { Link } from 'react-router-dom'
import { IconBolt, IconEye, IconEyeOff } from './icons'

/** One Hairline figure only: a plug drawn toward a home socket.
 *  The vanilla entry keeps the bundle to this single figure; play mode
 *  gives touch devices the same gentle movement, and Hairline rests
 *  under prefers-reduced-motion. */
function AuthPlugFigure() {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!ref.current) return
    const figure = plug(ref.current, {
      intensity: 0.45,
      play: true,
      theme: 'dark',
      label: 'A plug drawn toward a wall socket',
    })
    return () => figure.destroy()
  }, [])

  return (
    <div
      ref={ref}
      className="mx-auto mt-5 aspect-[5/4] w-56 max-w-full min-[860px]:mx-0 min-[860px]:mt-8 min-[860px]:w-[340px]"
      style={
        {
          '--hairline-plate': '#0c1f16',
          '--hairline-hi': '#e7f6ec',
          '--hairline-edge': '#9fc7aa',
          '--hairline-mid': '#5f8a6d',
          '--hairline-lo': '#244434',
          '--hairline-stroke': 0.9,
        } as CSSProperties
      }
    />
  )
}

/** Split-screen auth shell: dark brand panel (desktop) + form.
 *  On mobile the brand panel collapses to a compact header so the
 *  form stays above the fold. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-full flex-1 min-[860px]:grid-cols-[1.1fr_1fr]">
      <div className="bg-[#0c1f16] px-6 py-6 text-[#d7e4da] min-[860px]:flex min-[860px]:flex-col min-[860px]:justify-center min-[860px]:px-14 min-[860px]:py-12">
        <Link to="/" className="flex items-center gap-2.5 text-[17px] font-semibold tracking-tight text-white">
          <span className="grid h-8 w-8 place-items-center rounded-[9px] bg-[#22c55e] text-[#052e16]">
            <IconBolt className="h-[17px] w-[17px]" />
          </span>
          ChargeNear
        </Link>
        <div className="hidden min-[860px]:block">
          <h2 className="mt-8 max-w-[460px] text-[36px] font-semibold leading-[1.15] tracking-tight text-white">
            Charge near home, anywhere in the twin cities.
          </h2>
          <p className="mt-4 max-w-[440px] text-base leading-relaxed text-[#a9c4b1]">
            Discover community-hosted EV chargers in Islamabad and Rawalpindi,
            book a slot in Pakistan Time, and get the exact location only
            after the host accepts.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-[#c4d8c9]">
            <li className="flex gap-2.5">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
              Exact address stays private until your booking is confirmed
            </li>
            <li className="flex gap-2.5">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
              One account — drive, host, or do both
            </li>
            <li className="flex gap-2.5">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
              All booking times in PKT, wherever you are
            </li>
          </ul>
        </div>
        <AuthPlugFigure />
      </div>
      <div className="flex items-start justify-center px-5 py-10 min-[860px]:items-center min-[860px]:px-10">
        <div className="w-full max-w-[400px]">{children}</div>
      </div>
    </div>
  )
}

interface PasswordFieldProps {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  autoComplete: string
  placeholder: string
  disabled?: boolean
  minLength?: number
}

/** Password input with show/hide toggle. */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  placeholder,
  disabled,
  minLength,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  return (
    <div>
      <label htmlFor={id} className="cn-label">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          minLength={minLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="cn-input pr-11"
          placeholder={placeholder}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700"
        >
          {visible ? <IconEyeOff className="h-[18px] w-[18px]" /> : <IconEye className="h-[18px] w-[18px]" />}
        </button>
      </div>
    </div>
  )
}
