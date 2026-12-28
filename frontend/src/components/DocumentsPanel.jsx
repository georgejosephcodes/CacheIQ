import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmButton, LoadingBlock } from './ui.jsx';
import { api } from '../lib/api.js';
import { useDebouncedValue } from '../lib/hooks.js';
import {
  formatBytes,
  formatCount,
  getFileContentType,
  getFileProblem,
} from '../trace.js';

const DOC_LIST_LIMIT = 200; // Matches DOCUMENT_LIST_LIMIT in backend/src/services/documentStore.js
const DOC_STATUS = {
  ready: { job: 'completed', label: 'Ready' },
  reading: { job: 'active', label: 'Reading (queued / processing)' },
  failed: { job: 'failed', label: 'Failed' },
};

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? '').split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.readAsDataURL(file);
  });
}

function fileBadge(fileName = '') {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'PDF';
  if (lower.endsWith('.md')) return 'MD';
  return 'TXT';
}

function makeItemId(file) {
  return `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`;
}

export const DocumentRow = memo(function DocumentRow({
  doc,
  deleting,
  online,
  selected = false,
  onToggleSelect,
  onDelete,
}) {
  const status = DOC_STATUS[doc.status] ?? { job: 'waiting', label: doc.status };
  const canSelect = doc.status === 'ready' && typeof onToggleSelect === 'function';
  const added = doc.addedAt
    ? new Date(doc.addedAt).toLocaleString('en-GB', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
    : '—';

  return (
    <li data-job={status.job} className={selected ? 'doc-selected' : undefined}>
      {canSelect ? (
        <input
          type="checkbox"
          className="doc-check"
          checked={selected}
          aria-label={`Search in ${doc.source}`}
          onChange={() => onToggleSelect(doc.id)}
        />
      ) : (
        <i className="key" aria-hidden="true" />
      )}
      <div>
        <strong>{doc.source}</strong>
        <small>
          {status.label} · {formatCount(doc.passages)} {doc.passages === 1 ? 'passage' : 'passages'} · added {added}
        </small>
        {doc.error ? (
          <small className="why">
            Reason: {doc.error}. <a href="#/jobs">Inspect on Jobs</a>
          </small>
        ) : null}
      </div>
      <ConfirmButton
        label={deleting ? 'Deleting…' : 'Delete'}
        small
        confirmLabel="Yes, delete"
        busyLabel="Deleting…"
        disabled={deleting || !online}
        onConfirm={() => onDelete(doc)}
      />
    </li>
  );
});

export function DocumentsPanel({
  online,
  refreshKey = 0,
  defaultOpen = false,
  selectedDocIds = [],
  onChangeSelectedDocIds,
  onReadyDocsChange,
  onDocsCountChange,
}) {
  const [showAddForm, setShowAddForm] = useState(defaultOpen);
  const [queuedFiles, setQueuedFiles] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [formError, setFormError] = useState('');
  const [formResult, setFormResult] = useState({ text: '', bad: false });
  const [submitting, setSubmitting] = useState(false);

  const [docs, setDocs] = useState([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [docsError, setDocsError] = useState('');
  const [docsReadAt, setDocsReadAt] = useState(null);
  const [listResult, setListResult] = useState({ text: '', bad: false });
  const [filterText, setFilterText] = useState('');
  const [deletingIds, setDeletingIds] = useState(() => new Set());

  const debouncedFilter = useDebouncedValue(filterText.trim().toLowerCase(), 150);
  const fileRef = useRef(null);
  const submittingRef = useRef(false);
  const listAbortRef = useRef(null);

  const refreshDocs = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    const res = await api('/api/documents', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false });
    if (res.aborted) return;

    if (res.ok) {
      const list = Array.isArray(res.data.documents) ? res.data.documents : [];
      setDocs(list);
      setDocsLoaded(true);
      setDocsError('');
      setDocsReadAt(new Date().toLocaleTimeString('en-GB'));
      if (onDocsCountChange) onDocsCountChange(list.length);
      if (onReadyDocsChange) {
        onReadyDocsChange(list.filter((d) => d.status === 'ready').map((d) => ({ id: d.id, source: d.source })));
      }
      if (onChangeSelectedDocIds) {
        const readyIds = new Set(list.filter((d) => d.status === 'ready').map((d) => d.id));
        onChangeSelectedDocIds((prev) => {
          const next = prev.filter((id) => readyIds.has(id));
          return next.length === prev.length ? prev : next;
        });
      }
    } else {
      setDocsError(res.message);
    }
  }, [onChangeSelectedDocIds, onDocsCountChange, onReadyDocsChange]);

  const hasReading = useMemo(() => docs.some((d) => d.status === 'reading'), [docs]);

  useEffect(() => {
    refreshDocs();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [refreshDocs, refreshKey]);

  // Only poll aggressively while a document is actively queued/processing so
  // idle sessions do not burn the 60 req/min API rate-limit quota.
  useEffect(() => {
    if (!hasReading) return undefined;
    const id = setInterval(() => {
      if (!document.hidden && online) refreshDocs();
    }, 4000);
    return () => clearInterval(id);
  }, [hasReading, online, refreshDocs]);

  const addFiles = useCallback((fileList) => {
    const incoming = Array.from(fileList ?? []);
    if (incoming.length === 0) return;
    setFormError('');
    setFormResult({ text: '', bad: false });

    setQueuedFiles((prev) => {
      const existing = new Set(prev.map((item) => `${item.file.name}:${item.file.size}:${item.file.lastModified}`));
      const next = [...prev];
      for (const file of incoming) {
        const fingerprint = `${file.name}:${file.size}:${file.lastModified}`;
        if (existing.has(fingerprint)) continue;
        existing.add(fingerprint);
        const problem = getFileProblem(file);
        next.push({
          id: makeItemId(file),
          file,
          status: problem ? 'invalid' : 'pending',
          note: problem || '',
        });
      }
      return next;
    });
  }, []);

  const removeQueued = useCallback((id) => {
    setQueuedFiles((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const validQueuedCount = useMemo(
    () => queuedFiles.filter((item) => item.status === 'pending' || item.status === 'error').length,
    [queuedFiles]
  );

  const handleUploadAll = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const targets = queuedFiles.filter((item) => item.status === 'pending' || item.status === 'error');
    if (targets.length === 0) {
      setFormError('Select one or more valid .pdf, .md, or .txt files first.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setFormError('');
    setFormResult({ text: '', bad: false });

    let succeeded = 0;
    let failed = 0;
    const succeededIds = new Set();

    try {
      for (const item of targets) {
        setQueuedFiles((prev) => prev.map((entry) => (
          entry.id === item.id ? { ...entry, status: 'uploading', note: 'Reading file…' } : entry
        )));

        const type = getFileContentType(item.file);
        let payloadContent = '';
        try {
          payloadContent = type === 'application/pdf'
            ? await readBase64(item.file)
            : await item.file.text();
        } catch {
          failed += 1;
          setQueuedFiles((prev) => prev.map((entry) => (
            entry.id === item.id ? { ...entry, status: 'error', note: 'Could not read this file.' } : entry
          )));
          continue;
        }

        if (type !== 'application/pdf' && !payloadContent.trim()) {
          failed += 1;
          setQueuedFiles((prev) => prev.map((entry) => (
            entry.id === item.id ? { ...entry, status: 'error', note: 'File contains no readable text.' } : entry
          )));
          continue;
        }

        setQueuedFiles((prev) => prev.map((entry) => (
          entry.id === item.id ? { ...entry, status: 'uploading', note: 'Queueing…' } : entry
        )));

        const res = await api('/api/documents', {
          method: 'POST',
          body: {
            source: item.file.name,
            content: payloadContent,
            contentType: type,
          },
        });

        if (!res.ok) {
          failed += 1;
          setQueuedFiles((prev) => prev.map((entry) => (
            entry.id === item.id ? { ...entry, status: 'error', note: res.message } : entry
          )));
          continue;
        }

        succeeded += 1;
        succeededIds.add(item.id);
      }

      if (succeededIds.size > 0) {
        setQueuedFiles((prev) => prev.filter((entry) => !succeededIds.has(entry.id)));
        refreshDocs();
      }

      if (succeeded > 0 && failed === 0) {
        setFormResult({
          text: `${formatCount(succeeded)} ${succeeded === 1 ? 'document' : 'documents'} queued for ingestion. Each file answers queries once status shows Ready.`,
          bad: false,
        });
      } else if (succeeded > 0 && failed > 0) {
        setFormResult({
          text: `${formatCount(succeeded)} queued, ${formatCount(failed)} failed. Check the remaining items below.`,
          bad: true,
        });
      } else if (failed > 0) {
        setFormResult({
          text: `${formatCount(failed)} ${failed === 1 ? 'file' : 'files'} failed to upload. Review the error below.`,
          bad: true,
        });
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDelete = useCallback(async (doc) => {
    if (deletingIds.has(doc.id)) return;
    setDeletingIds((prev) => new Set(prev).add(doc.id));
    setListResult({ text: '', bad: false });
    try {
      const res = await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setListResult({
          text: `${doc.source} deleted.${res.data.deletedChunks > 0 ? ' Your cached answers are being cleared.' : ''}`,
          bad: false,
        });
        await refreshDocs();
      } else if (res.status === 404) {
        setListResult({ text: `${doc.source} was already deleted.`, bad: false });
        await refreshDocs();
      } else {
        setListResult({ text: res.message, bad: true });
      }
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(doc.id);
        return next;
      });
    }
  }, [deletingIds, refreshDocs]);

  const handleDeleteSelected = useCallback(async () => {
    const ids = [...selectedDocIds];
    if (ids.length === 0) return;
    setDeletingIds((prev) => new Set([...prev, ...ids]));
    setListResult({ text: '', bad: false });
    let deleted = 0;
    let failed = 0;
    try {
      for (const id of ids) {
        const res = await api(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (res.ok || res.status === 404) deleted += 1;
        else failed += 1;
      }
      if (onChangeSelectedDocIds) onChangeSelectedDocIds([]);
      await refreshDocs();
      setListResult(failed === 0
        ? { text: `Deleted ${formatCount(deleted)} ${deleted === 1 ? 'document' : 'documents'}. Cached answers are being cleared.`, bad: false }
        : { text: `Deleted ${formatCount(deleted)}, failed ${formatCount(failed)}. Check any remaining items below.`, bad: true });
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  }, [onChangeSelectedDocIds, refreshDocs, selectedDocIds]);

  const toggleSelect = useCallback((id) => {
    if (!onChangeSelectedDocIds) return;
    onChangeSelectedDocIds((prev) => (
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    ));
  }, [onChangeSelectedDocIds]);

  const readyDocs = useMemo(() => docs.filter((d) => d.status === 'ready'), [docs]);

  const filteredDocs = useMemo(() => {
    if (!debouncedFilter) return docs;
    return docs.filter((d) => (
      d.source?.toLowerCase().includes(debouncedFilter) ||
      d.status?.toLowerCase().includes(debouncedFilter)
    ));
  }, [docs, debouncedFilter]);

  return (
    <div className="your-docs" id="your-documents">
      <div className="subhead-row">
        <div>
          <h2>Your documents</h2>
          <p className="help">
            {docsLoaded
              ? docs.length >= DOC_LIST_LIMIT
                ? `Newest ${DOC_LIST_LIMIT} documents stored under your account.`
                : `${formatCount(docs.length)} ${docs.length === 1 ? 'document' : 'documents'} private to your account.`
              : 'Loading your uploaded documents…'}
            {docsReadAt ? ` · Updated ${docsReadAt}` : ''}
          </p>
        </div>
        <div className="action-row compact-actions">
          <button
            type="button"
            className="btn small primary"
            aria-expanded={showAddForm}
            onClick={() => setShowAddForm((v) => !v)}
          >
            {showAddForm ? 'Hide uploader' : 'Upload documents'}
          </button>
          <button type="button" className="btn small" onClick={refreshDocs}>
            Refresh
          </button>
        </div>
      </div>

      {showAddForm ? (
        <form className="inline-doc-form" onSubmit={handleUploadAll} noValidate>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf"
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <div
            className={`upload-dropzone${dragging ? ' dragging' : ''}`}
            role="button"
            tabIndex={0}
            aria-label="Upload PDF, Markdown, or text documents. Click to browse or drag and drop multiple files."
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
          >
            <svg className="upload-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 16V4m0 0l-4.5 4.5M12 4l4.5 4.5" />
              <path d="M4 16.5v1.75A1.75 1.75 0 005.75 20h12.5A1.75 1.75 0 0020 18.25V16.5" />
            </svg>
            <strong>Drop documents here, or click to browse</strong>
            <span>Select one or multiple <code>.pdf</code>, <code>.md</code>, or <code>.txt</code> files (up to 7 MB each)</span>
          </div>

          {queuedFiles.length > 0 ? (
            <div className="upload-queue">
              <div className="upload-queue-head">
                <span className="help">
                  {formatCount(queuedFiles.length)} {queuedFiles.length === 1 ? 'file' : 'files'} selected
                </span>
                <button
                  type="button"
                  className="link-btn"
                  disabled={submitting}
                  onClick={() => setQueuedFiles([])}
                >
                  Clear all
                </button>
              </div>
              <ul className="upload-list" aria-label="Files ready to upload">
                {queuedFiles.map((item) => (
                  <li key={item.id} data-upload-state={item.status}>
                    <span className="file-type-chip">{fileBadge(item.file.name)}</span>
                    <div className="upload-meta">
                      <strong>{item.file.name}</strong>
                      <small>
                        {formatBytes(item.file.size)}
                        {item.note ? ` · ${item.note}` : ' · Ready to queue'}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn small ghost"
                      disabled={submitting || item.status === 'uploading'}
                      aria-label={`Remove ${item.file.name}`}
                      onClick={() => removeQueued(item.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {formError ? <p className="error" role="alert">{formError}</p> : null}

          {queuedFiles.length > 0 ? (
            <div className="upload-actions">
              <button
                type="submit"
                className="btn primary small"
                disabled={submitting || !online || validQueuedCount === 0}
              >
                {submitting
                  ? 'Uploading…'
                  : validQueuedCount > 1
                    ? `Upload ${formatCount(validQueuedCount)} documents`
                    : validQueuedCount === 1
                      ? 'Upload 1 document'
                      : 'No valid files'}
              </button>
            </div>
          ) : null}

          {formResult.text ? (
            <p className={`result${formResult.bad ? ' bad' : ''}`} role="status">{formResult.text}</p>
          ) : null}
        </form>
      ) : null}

      <ul className="legend doc-legend" aria-label="Document status legend">
        <li data-job="completed"><i className="key" aria-hidden="true" />Ready</li>
        <li data-job="active"><i className="key" aria-hidden="true" />Reading (queued or processing)</li>
        <li data-job="failed"><i className="key" aria-hidden="true" />Failed</li>
      </ul>

      {docsError && docsLoaded ? (
        <p className="notice bad" role="alert">
          Could not refresh documents ({docsError}). Showing last snapshot from {docsReadAt}.
        </p>
      ) : null}

      {listResult.text ? (
        <p className={`result${listResult.bad ? ' bad' : ''}`} role="status">{listResult.text}</p>
      ) : null}

      {readyDocs.length > 0 && onChangeSelectedDocIds ? (
        <div className="doc-scope-bar">
          <span className="help">
            {selectedDocIds.length === 0
              ? `Searching all ${formatCount(readyDocs.length)} ready ${readyDocs.length === 1 ? 'document' : 'documents'}. Check specific files to limit a query.`
              : `Searching ${formatCount(selectedDocIds.length)} selected ${selectedDocIds.length === 1 ? 'document' : 'documents'}.`}
          </span>
          {selectedDocIds.length > 0 ? (
            <div className="inline-actions">
              <ConfirmButton
                label={`Delete ${formatCount(selectedDocIds.length)} selected`}
                small
                question={`Delete ${formatCount(selectedDocIds.length)} selected ${selectedDocIds.length === 1 ? 'document' : 'documents'}?`}
                confirmLabel="Yes, delete"
                busyLabel="Deleting…"
                disabled={!online}
                onConfirm={handleDeleteSelected}
              />
              <button type="button" className="link-btn" onClick={() => onChangeSelectedDocIds([])}>
                Use all docs
              </button>
            </div>
          ) : readyDocs.length > 1 ? (
            <button type="button" className="link-btn" onClick={() => onChangeSelectedDocIds(readyDocs.map((d) => d.id))}>
              Select all
            </button>
          ) : null}
        </div>
      ) : null}

      {docs.length > 0 ? (
        <div className="field compact-field">
          <label htmlFor="doc-filter" className="visually-hidden">Filter your documents</label>
          <input
            id="doc-filter"
            type="search"
            value={filterText}
            placeholder="Filter by file name or status…"
            onChange={(e) => setFilterText(e.target.value)}
          />
        </div>
      ) : null}

      {!docsLoaded && !docsError ? (
        <LoadingBlock label="Loading your documents…" />
      ) : !docsLoaded && docsError ? (
        <p className="empty" role="alert">Documents could not be read: {docsError}</p>
      ) : filteredDocs.length === 0 ? (
        <p className="empty">
          {docs.length === 0
            ? 'No documents uploaded yet. Upload one or more .pdf, .md, or .txt files to ground answers in your own knowledge base.'
            : 'No documents match your filter.'}
        </p>
      ) : (
        <ul className="doc-list">
          {filteredDocs.map((doc) => (
            <DocumentRow
              key={doc.id}
              doc={doc}
              deleting={deletingIds.has(doc.id)}
              online={online}
              selected={selectedDocIds.includes(doc.id)}
              onToggleSelect={onChangeSelectedDocIds ? toggleSelect : undefined}
              onDelete={handleDelete}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
