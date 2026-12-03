import { MARK, WORD } from '../../../shared/logo'
import { PRODUCT_NAME } from '../../../shared/product'

/** The quotation mark shared with the desktop icon. */
export function Logo({ size = 28, className = 'text-accent' }: { size?: number; className?: string }) {
  return (
    <svg data-testid="logo" role="img" aria-label={PRODUCT_NAME} width={size} height={size} viewBox="0 0 100 100" className={`shrink-0 ${className}`}>
      <path fill="currentColor" d={MARK} />
    </svg>
  )
}

/** The mark and product name, sized by height. */
export function Wordmark({ height = 32 }: { height?: number }) {
  return (
    <svg data-testid="wordmark" role="img" aria-label={PRODUCT_NAME} height={height} width={(height * 286) / 80} viewBox="0 0 286 80" className="shrink-0">
      <path style={{ fill: 'color-mix(in srgb, var(--primary), var(--accent))' }} transform="translate(0 5) scale(.65)" d={MARK} />
      <path className="text-ink" fill="currentColor" transform="translate(82 55) scale(.053 -.053)" d={WORD} />
    </svg>
  )
}
