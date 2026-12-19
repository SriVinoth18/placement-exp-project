import api from '../services/api';

export default function ExperienceList({ experiences = [] }) {
  const handleDownload = async (experience) => {
    try {
      const response = await api.get(`/api/experiences/${experience._id}/download`, {
        responseType: 'blob',
      });

      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', experience.fileName || `${experience.title}.pdf`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Download failed:', error);
      alert('Failed to download PDF. Please try again.');
    }
  };

  if (!experiences.length) {
    return (
      <div className="rounded-2xl border border-vault-border bg-white p-6 text-sm text-vault-muted shadow-sm">
        No experience PDFs uploaded for this company yet.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {experiences.map((exp) => (
        <div
          key={exp._id}
          className="flex flex-col gap-4 rounded-2xl border border-vault-border bg-white p-5 shadow-sm transition hover:border-vault-accent hover:shadow-md sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <h4 className="font-semibold text-vault-heading">{exp.title}</h4>
            <div className="mt-1 flex flex-wrap gap-2 text-sm text-vault-muted">
              {exp.year && <span>Year: {exp.year}</span>}
              {exp.role && <span>• Role: {exp.role}</span>}
              {exp.college && <span>• {exp.college}</span>}
              {exp.branch && <span>• {exp.branch}</span>}
            </div>
          </div>
          <button
            onClick={() => handleDownload(exp)}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-vault-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-vault-primaryHover focus:outline-none focus:ring-2 focus:ring-vault-accent focus:ring-offset-2"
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
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Download PDF
          </button>
        </div>
      ))}
    </div>
  );
}
