import {useId} from 'react'
import {cx} from '../lib/util'

/** Stylized roasted coffee mug SVG used across Home, Caffeine Tracker, and Memory Calendar. */
export const CoffeeCupSvg = ({
  size = 44,
  fillRatio = 0.72,
  steaming = true,
  className
}: {
  size?: number
  fillRatio?: number
  steaming?: boolean
  className?: string
}) => {
  const clipId = useId()
  const clamped = Math.max(0, Math.min(1, fillRatio))
  // Inner cup cavity spans y=25..47 (22 units tall)
  const liquidH = Math.round(20 * clamped)
  const liquidY = 47 - liquidH

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cx('coffee-svg', className)}
      aria-hidden="true"
    >
      {/* Gentle steam wisps */}
      {steaming && (
        <g className="coffee-steam" stroke="var(--accent-fg)" strokeWidth="2.4" strokeLinecap="round" opacity="0.72">
          <path d="M24 19c-2-3 2-5.5 0-8.5" />
          <path d="M32 17c-2-3.5 2-6 0-9.5" />
          <path d="M40 19c-2-3 2-5.5 0-8.5" />
        </g>
      )}
      {/* Cup handle */}
      <path
        d="M46 28h3.5a6.5 6.5 0 0 1 0 13H45"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Cup silhouette clip */}
      <defs>
        <clipPath id={clipId}>
          <path d="M16 25h30l-2.4 17.5a8 8 0 0 1-7.9 6.9H26.3a8 8 0 0 1-7.9-6.9L16 25Z" />
        </clipPath>
      </defs>
      {/* Ceramic cup body */}
      <path
        d="M16 25h30l-2.4 17.5a8 8 0 0 1-7.9 6.9H26.3a8 8 0 0 1-7.9-6.9L16 25Z"
        fill="var(--surface-2)"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      {/* Coffee fill level inside cup */}
      {clamped > 0 && (
        <g clipPath={`url(#${clipId})`}>
          <rect x="14" y={liquidY} width="36" height={liquidH + 4} fill="#6b3fa0" opacity="0.88" />
          <ellipse cx="31" cy={liquidY} rx="15" ry="2.6" fill="#d9a066" opacity="0.95" />
        </g>
      )}
      {/* Rim */}
      <ellipse cx="31" cy="25" rx="15" ry="3.2" fill={clamped > 0.85 ? '#c78a52' : 'var(--surface)'} stroke="currentColor" strokeWidth="2.8" />
      {/* Saucer */}
      <path d="M12 53.5h38" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" opacity="0.85" />
      <path d="M21 57h20" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity="0.45" />
    </svg>
  )
}
