import { useEffect, useState } from 'react';
import RoundTimeline from './RoundTimeline';
import ExperienceList from './ExperienceList';
import PlaceVaultAssistant from './PlaceVaultAssistant';

export default function CompanyDetailView({ company }) {
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    setLogoError(false);
  }, [company?.logoUrl]);

  if (!company) return null;

  return (
    <>
      <div className="mt-6 flex flex-col gap-6 rounded-2xl border border-vault-border bg-white p-6 shadow-sm sm:flex-row sm:items-start sm:p-8">
        <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-vault-bg bg-vault-surface p-3 sm:h-28 sm:w-28">
          {company.logoUrl && !logoError ? (
            <img
              src={company.logoUrl}
              alt={company.name}
              onError={() => setLogoError(true)}
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <span className="text-3xl font-bold text-vault-primary">
              {company.name.charAt(0)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            {company.name}
          </h1>
          {company.description && (
            <p className="mt-2.5 leading-relaxed text-slate-700">{company.description}</p>
          )}
          {company.website && (
            <a
              href={company.website}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-vault-primary transition hover:text-vault-primaryHover"
            >
              Visit careers page
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14" />
                <path d="m12 5 7 7-7 7" />
              </svg>
            </a>
          )}
        </div>
      </div>

      <PlaceVaultAssistant key={company._id} company={company} />

      <section className="mt-10">
        <h2 className="mb-6 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          Recruitment Process
        </h2>
        <RoundTimeline rounds={company.rounds} />
      </section>

      <section className="mt-10">
        <h2 className="mb-6 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          Experience PDFs
        </h2>
        <ExperienceList experiences={company.experiences} />
      </section>
    </>
  );
}
