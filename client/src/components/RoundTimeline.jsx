export default function RoundTimeline({ rounds = [] }) {
  if (!rounds.length) {
    return (
      <div className="rounded-2xl border border-vault-border bg-white p-6 text-sm text-vault-muted shadow-sm">
        No recruitment rounds have been added for this company yet.
      </div>
    );
  }

  const sortedRounds = [...rounds].sort((a, b) => a.order - b.order);

  return (
    <ol className="relative ml-4 space-y-6 border-l-2 border-[#C4B5FD] pl-7">
      {sortedRounds.map((round, index) => (
        <li key={round._id || index} className="relative">
          <span className="absolute -left-[2.3rem] top-4 flex h-8 w-8 items-center justify-center rounded-full bg-vault-primary text-sm font-bold text-white shadow-sm ring-4 ring-vault-bg">
            {round.order}
          </span>
          <div className="rounded-2xl border border-vault-border bg-white p-5 shadow-sm transition hover:border-vault-accent/60 hover:shadow-md">
            <div className="flex flex-wrap items-center gap-2.5">
              <h4 className="text-lg font-semibold text-vault-heading">{round.name}</h4>
              {round.duration && (
                <span className="rounded-full bg-vault-bg px-3 py-0.5 text-xs font-semibold text-vault-primary">
                  {round.duration}
                </span>
              )}
            </div>
            {round.description && (
              <p className="mt-2 text-sm leading-relaxed text-vault-muted">{round.description}</p>
            )}
            {round.tips && (
              <p className="mt-3 rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
                <span className="font-semibold">Tip:</span> {round.tips}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
