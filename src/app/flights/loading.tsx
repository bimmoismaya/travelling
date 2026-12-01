// Skeleton saat halaman server dimuat (FR-U2).
export default function Loading() {
  return (
    <div aria-busy="true" aria-live="polite" className="mx-auto max-w-3xl animate-pulse space-y-3" data-testid="skeleton">
      <div className="h-6 w-1/3 rounded bg-sunken" />
      <div className="h-24 rounded bg-sunken" />
      <div className="h-24 rounded bg-sunken" />
    </div>
  );
}
