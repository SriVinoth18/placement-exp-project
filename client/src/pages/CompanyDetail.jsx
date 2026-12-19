import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Navbar from '../components/Navbar';
import CompanyDetailView from '../components/CompanyDetailView';
import LoadingSpinner from '../components/LoadingSpinner';
import api from '../services/api';

export default function CompanyDetail() {
  const { slug } = useParams();
  const [company, setCompany] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    async function fetchCompany() {
      setLoading(true);
      setError(null);
      try {
        const { data } = await api.get(`/api/companies/${slug}`);
        setCompany(data);
      } catch (err) {
        console.error(err);
        setError(err.response?.status === 404 ? 'Company not found' : 'Failed to load company');
      } finally {
        setLoading(false);
      }
    }
    fetchCompany();
  }, [slug]);

  return (
    <div className="min-h-screen bg-vault-bg">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <Link
          to="/"
          className="inline-flex items-center gap-2 rounded-xl border border-vault-border bg-white px-4 py-2 text-sm font-semibold text-vault-primary shadow-sm transition hover:border-vault-accent hover:bg-vault-surface hover:text-vault-primaryHover"
        >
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
            <path d="M19 12H5" />
            <path d="m12 19-7-7 7-7" />
          </svg>
          Back to companies
        </Link>

        {loading ? (
          <div className="flex justify-center py-20">
            <LoadingSpinner size="lg" />
          </div>
        ) : error ? (
          <div className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-red-700">
            {error}
          </div>
        ) : (
          <CompanyDetailView company={company} />
        )}
      </main>
    </div>
  );
}
