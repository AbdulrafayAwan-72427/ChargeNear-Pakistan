/**
 * Persistent banner shown on every page that contains demonstration data.
 * Not dismissible — users must always know the data is for demonstration only.
 */
export default function DemoNotice() {
  return (
    <div
      role="status"
      aria-label="Demonstration data notice"
      className="w-full bg-amber-50 border-b border-amber-300 px-4 py-2 text-center text-xs text-amber-800 font-medium"
    >
      ⚠️ Demonstration data only — charger locations, availability, and details
      shown here are <strong>not real</strong> and must not be used for navigation.
    </div>
  )
}
