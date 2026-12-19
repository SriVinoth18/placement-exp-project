import CompanyCard from './CompanyCard';

export default function CompanyGrid({ companies }) {
  if (!companies.length) {
    return (
      <div className="rounded-2xl border border-dashed border-vault-border bg-white p-12 text-center shadow-sm">
        <p className="text-lg font-semibold text-vault-heading">No companies found</p>
        <p className="mt-2 text-sm text-vault-muted">
          Try a different search term or check back later.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
      {companies.map((company) => (
        <CompanyCard key={company._id || company.slug} company={company} />
      ))}
    </div>
  );
}
