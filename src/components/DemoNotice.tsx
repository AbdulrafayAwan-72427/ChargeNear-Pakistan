/**
 * Persistent notice shown on every page that contains demonstration data.
 * Not dismissible — users must always know the data is for demonstration only.
 * Rendered as a compact inline tag row so it does not eat map height.
 */
export default function DemoNotice() {
  return (
    <div
      role="status"
      aria-label="Demonstration data notice"
      className="w-full bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-xs text-amber-900"
    >
      <strong className="font-semibold">Demonstration data only.</strong>{' '}
      Locations and availability are not real, and demo chargers cannot be booked.
    </div>
  )
}
