// Small line icons for each job type. Decorative: the label next to them carries the meaning.
const PATHS = {
  dropoff: (<><path d="M12 3v8m0 0-3-3m3 3 3-3" /><path d="M4 14h16v6H4z" /></>),
  swap: (<><path d="M4 8h14m0 0-3-3m3 3-3 3" /><path d="M20 16H6m0 0 3-3m-3 3 3 3" /></>),
  pickup_return: (<><path d="M9 4 4 9l5 5" /><path d="M4 9h9a6 6 0 0 1 0 12h-2" /></>),
  straight_pickup: (<><path d="M12 15V4m0 0L8.5 7.5M12 4l3.5 3.5" /><path d="M4 20h16" /></>),
  hourly: (<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
};

export default function JobIcon({ type, size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[type] || PATHS.dropoff}
    </svg>
  );
}
