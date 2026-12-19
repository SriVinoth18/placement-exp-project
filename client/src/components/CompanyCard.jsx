import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

export default function CompanyCard({ company }) {
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    setLogoError(false);
  }, [company.logoUrl]);

  return (
    <Link
      to={`/companies/${company.slug}`}
      className="group flex h-full flex-col items-center rounded-2xl border border-vault-border bg-white p-6 shadow-sm transition-all duration-200 hover:-translate-y-1 hover:border-vault-accent hover:shadow-lg hover:shadow-violet-900/10"
    >
      <div className="mb-4 flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-vault-bg bg-vault-surface p-3">
        {company.logoUrl && !logoError ? (
          <img
            src={company.logoUrl}
            alt={`${company.name} logo`}
            onError={() => setLogoError(true)}
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-2xl font-bold text-vault-primary">
            {company.name.charAt(0)}
          </div>
        )}
      </div>
      <h3 className="text-center text-lg font-bold text-vault-heading transition-colors group-hover:text-vault-primary">
        {company.name}
      </h3>
      {company.description && (
        <p className="mt-2 line-clamp-2 text-center text-sm leading-relaxed text-vault-muted">
          {company.description}
        </p>
      )}
    </Link>
  );
}
