import { useEffect, useMemo, useState } from 'react';
import Navbar from '../components/Navbar';
import CompanyGrid from '../components/CompanyGrid';
import LoadingSpinner from '../components/LoadingSpinner';
import api from '../services/api';

export default function Home() {
  const [companies, setCompanies] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    async function fetchCompanies() {
      try {
        const { data } = await api.get('/api/companies');
        setCompanies(data);
      } catch (err) {
        console.error(err);
        setError('Failed to load companies');
      } finally {
        setLoading(false);
      }
    }
    fetchCompanies();
  }, []);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return companies;
    return companies.filter((c) => c.name.toLowerCase().includes(query));
  }, [companies, search]);

  return (
    <div className="min-h-screen bg-vault-bg">
      <Navbar />
      <main className="mx-auto max-w-6xl px-4 pb-12 pt-5 sm:px-6 lg:pt-6">
        {/* Compact Responsive Hero Section */}
        <section className="mb-5 flex flex-col-reverse items-center justify-between gap-4 md:flex-row md:gap-6">
          <div className="w-full max-w-lg shrink-0 text-center md:text-left">
            <h1 className="text-3xl font-extrabold tracking-tight text-vault-heading sm:text-4xl lg:text-[2.5rem] lg:leading-[1.12]">
              Placement Companies
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-vault-muted sm:text-base">
              Explore recruitment rounds and read your seniors&apos; experiences.
            </p>

            <div className="relative mx-auto mt-5 max-w-md md:mx-0">
              <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-vault-muted">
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
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
              </span>
              <input
                type="search"
                placeholder="Search companies..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl border border-vault-border bg-white py-2.5 pl-10 pr-4 text-sm text-vault-heading shadow-sm transition placeholder:text-slate-400 focus:border-vault-accent focus:outline-none focus:ring-2 focus:ring-vault-accent/30"
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-center md:flex-1 md:justify-center lg:pr-6">
            <img
              src="/placement-hero.png"
              alt="Placement experiences illustration"
              className="h-40 w-auto max-w-full object-contain drop-shadow-[0_14px_20px_rgba(76,29,149,0.16)] sm:h-48 md:h-52 lg:h-64"
            />
          </div>
        </section>

        {loading ? (
          <div className="flex justify-center py-20">
            <LoadingSpinner size="lg" />
          </div>
        ) : error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-red-700">
            {error}
          </div>
        ) : (
          <CompanyGrid companies={filtered} />
        )}
      </main>
    </div>
  );
}
