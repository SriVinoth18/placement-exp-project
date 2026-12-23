import assert from 'node:assert/strict';
import {
  buildPreviewPageUrl,
  previewCitationPdf,
} from '../src/services/pdfPreview.js';

async function runPdfPreviewTests() {
  // 1. Page URL preserves #page=N cleanly
  assert.equal(buildPreviewPageUrl('blob:http://localhost/123', 2), 'blob:http://localhost/123#page=2');
  assert.equal(buildPreviewPageUrl('blob:http://localhost/123', null), 'blob:http://localhost/123');

  // 2. Successful citation preview opens tab with #page=N, clears opener, and NEVER downloads
  {
    let openedUrl = null;
    let revoked = false;
    const fakeTab = {
      closed: false,
      opener: { fake: true },
      document: {
        title: '',
        body: { replaceChildren() {} },
        createElement() {
          return { textContent: '', style: {} };
        },
      },
      location: {
        replace(url) {
          openedUrl = url;
        },
      },
      close() {
        this.closed = true;
      },
    };

    const result = await previewCitationPdf({
      source: { sourceId: 'S1', experienceId: 'exp_1', pageNumber: 3 },
      fetchPdfBlob: async (expId) => {
        assert.equal(expId, 'exp_1');
        return new Blob(['%PDF-1.4 fake'], { type: 'application/pdf' });
      },
      openWindow: (url, target) => {
        assert.equal(url, '');
        assert.equal(target, '_blank');
        return fakeTab;
      },
      createObjectUrl: () => 'blob:http://localhost/preview-1',
      revokeObjectUrl: () => {
        revoked = true;
      },
      revokeDelayMs: 50,
    });

    assert.equal(result.ok, true);
    assert.equal(fakeTab.opener, null, 'Opener must be cleared for security isolation');
    assert.equal(openedUrl, 'blob:http://localhost/preview-1#page=3');
    assert.equal(revoked, false, 'Blob URL must not be revoked synchronously before PDF loads');
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(revoked, true, 'Blob URL should be revoked after delay');
  }

  // 3. Popup-blocked behaviour returns friendly error and NEVER triggers download
  {
    let fetched = false;
    const blocked = await previewCitationPdf({
      source: { sourceId: 'S1', experienceId: 'exp_1', pageNumber: 1 },
      fetchPdfBlob: async () => {
        fetched = true;
        return new Blob(['%PDF-1.4']);
      },
      openWindow: () => null,
    });

    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'POPUP_BLOCKED');
    assert.equal(fetched, false, 'Should not fetch PDF if popup is blocked');
    assert.ok(blocked.message.toLowerCase().includes('pop-up'));
  }

  // 4. Preview fetch failure closes blank tab cleanly without leaving blank tabs
  {
    const fakeTab = {
      closed: false,
      opener: {},
      location: { replace() {} },
      close() {
        this.closed = true;
      },
    };

    const failed = await previewCitationPdf({
      source: { sourceId: 'S1', experienceId: 'exp_1', pageNumber: 1 },
      fetchPdfBlob: async () => {
        throw new Error('Network failure');
      },
      openWindow: () => fakeTab,
    });

    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'PREVIEW_FAILED');
    assert.equal(fakeTab.closed, true, 'Blank preview tab must close on fetch failure');
  }

  console.log('PlaceVault PDF citation preview tests: All 4 checks passed');
}

runPdfPreviewTests().catch((err) => {
  console.error('PDF preview test failed:', err);
  process.exitCode = 1;
});
