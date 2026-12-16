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
      className="w-full bg-amber-50 border-b border-amber-200 px-4 py-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-amber-900"
    >
      <span className="cn-chip cn-chip-amber">Demo data</span>
      <span>
        Demonstration data only — charger locations, availability, and details
        shown here are <strong>not real</strong> and must not be used for navigation.
        Demo chargers cannot be booked.
      </span>
    </div>
  )
}
