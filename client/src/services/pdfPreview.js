const DEFAULT_REVOKE_DELAY_MS = 120000;

export function buildPreviewPageUrl(blobUrl, pageNumber) {
  const parsedPage = Number(pageNumber);
  if (Number.isInteger(parsedPage) && parsedPage > 0) {
    return `${blobUrl}#page=${parsedPage}`;
  }
  return blobUrl;
}

export async function fetchAuthorizedPdfPreviewBlob(experienceId) {
  const { default: api } = await import('./api');
  const response = await api.get(`/api/experiences/${experienceId}/preview`, {
    responseType: 'blob',
  });
  return response.data;
}

/**
 * Opens an authenticated PDF citation preview in a new browser tab without
 * triggering an automatic file download or incrementing downloadCount.
 */
export async function previewCitationPdf({
  source,
  fetchPdfBlob = fetchAuthorizedPdfPreviewBlob,
  openWindow = (url, target) => window.open(url, target),
  createObjectUrl = (blob) => window.URL.createObjectURL(blob),
  revokeObjectUrl = (url) => window.URL.revokeObjectURL(url),
  revokeDelayMs = DEFAULT_REVOKE_DELAY_MS,
} = {}) {
  if (!source?.experienceId) {
    return {
      ok: false,
      reason: 'INVALID_SOURCE',
      message: 'This citation does not have an associated PDF document.',
    };
  }

  // Open the tab synchronously inside the click handler so popup blockers do not block it.
  // Omit noopener from features so we receive a real Window handle to detect blocking,
  // then immediately null out opener for safe isolation.
  const previewTab = openWindow('', '_blank');

  if (!previewTab || previewTab.closed) {
    return {
      ok: false,
      reason: 'POPUP_BLOCKED',
      message:
        'Pop-up was blocked by your browser. Please allow pop-ups for this site to preview PDFs.',
    };
  }

  try {
    previewTab.opener = null;
  } catch {
    // Ignore if browser restricts opener assignment
  }

  // Render a minimal safe loading message while the authorized PDF blob downloads
  try {
    if (previewTab.document?.body) {
      previewTab.document.title = 'Loading PDF Preview...';
      const msgEl = previewTab.document.createElement('p');
      msgEl.textContent = 'Loading PDF preview...';
      msgEl.style.fontFamily = 'system-ui, sans-serif';
      msgEl.style.padding = '24px';
      msgEl.style.color = '#1E293B';
      previewTab.document.body.replaceChildren(msgEl);
    }
  } catch {
    // Ignore cross-context DOM restrictions
  }

  try {
    const rawBlob = await fetchPdfBlob(source.experienceId);
    if (!rawBlob || rawBlob.size === 0) {
      throw new Error('EMPTY_PDF_BLOB');
    }

    const pdfBlob =
      rawBlob.type === 'application/pdf'
        ? rawBlob
        : new Blob([rawBlob], { type: 'application/pdf' });

    const blobUrl = createObjectUrl(pdfBlob);
    const targetUrl = buildPreviewPageUrl(blobUrl, source.pageNumber);

    if (previewTab.location?.replace) {
      previewTab.location.replace(targetUrl);
    } else {
      previewTab.location.href = targetUrl;
    }

    setTimeout(() => {
      revokeObjectUrl(blobUrl);
    }, revokeDelayMs);

    return {
      ok: true,
      targetUrl,
    };
  } catch {
    try {
      if (!previewTab.closed) {
        previewTab.close();
      }
    } catch {
      // Ignore close error
    }
    return {
      ok: false,
      reason: 'PREVIEW_FAILED',
      message:
        'Unable to preview the cited PDF right now. You can download it from the Experience PDFs section below.',
    };
  }
}
