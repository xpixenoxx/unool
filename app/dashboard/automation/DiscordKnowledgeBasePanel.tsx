'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { UnoolSelect } from '@/components/ui/unool-select';

interface Props {
  workspaceId: string;
  guildId: string;
  availableChannels: Array<{ id: string; name: string }>;
}

export default function DiscordKnowledgeBasePanel({ workspaceId, guildId, availableChannels }: Props) {
  const [faqs, setFaqs] = useState<any[]>([]);
  const [sources, setSources] = useState<any[]>([]);
  const [faqQ, setFaqQ] = useState('');
  const [faqA, setFaqA] = useState('');
  const [faqUrl, setFaqUrl] = useState('');
  const [faqKeywords, setFaqKeywords] = useState('');
  const [srcTitle, setSrcTitle] = useState('');
  const [srcType, setSrcType] = useState<'url' | 'document' | 'pinned_messages'>('url');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcContent, setSrcContent] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [srcChannelId, setSrcChannelId] = useState(availableChannels[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'success' | 'error'>('success');

  const load = useCallback(async () => {
    const res = await fetch(`/api/discord/ai/knowledge?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}`, { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) {
      setFaqs(data.faqs || []);
      setSources(data.sources || []);
    }
  }, [workspaceId, guildId]);

  useEffect(() => {
    void load();
  }, [load]);

  const addFaq = async () => {
    if (!faqQ.trim() || !faqA.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/discord/ai/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          kind: 'faq',
          question: faqQ,
          answer: faqA,
          sourceUrl: faqUrl,
          keywords: faqKeywords,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setFaqQ(''); setFaqA(''); setFaqUrl(''); setFaqKeywords('');
        setNoticeTone('success');
        setNotice('FAQ added!');
        await load();
      } else {
        setNoticeTone('error');
        setNotice(data.error || 'Failed to add FAQ');
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleFaq = async (faq: any) => {
    await fetch('/api/discord/ai/knowledge', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, faqId: faq.id, enabled: !faq.enabled }),
    });
    await load();
  };

  const deleteItem = async (kind: 'faq' | 'source', id: string) => {
    await fetch(`/api/discord/ai/knowledge?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}&kind=${kind}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  };

  const clearSelectedFile = () => {
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const acceptLocalFile = (file: File | undefined | null) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setNoticeTone('error');
      setNotice('File exceeds the 5 MB limit. Please choose a smaller document.');
      return;
    }
    setSrcType('document');
    setSelectedFile(file);
    if (!srcTitle.trim()) {
      setSrcTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
    }
    setNotice(null);
  };

  const addSource = async () => {
    if (srcType === 'document' && selectedFile) {
      setBusy(true);
      try {
        const form = new FormData();
        form.append('workspaceId', workspaceId);
        form.append('guildId', guildId);
        form.append('title', srcTitle.trim() || selectedFile.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
        form.append('file', selectedFile);
        const res = await fetch('/api/discord/ai/knowledge', {
          method: 'POST',
          body: form,
        });
        const data = await res.json();
        setNoticeTone(data.ok ? 'success' : 'error');
        setNotice(data.ok ? `Uploaded & indexed ${data.indexResult?.chunkCount || 0} chunk(s) from ${selectedFile.name}!` : data.error || 'Document upload failed');
        if (data.ok) {
          setSrcTitle('');
          setSrcContent('');
          clearSelectedFile();
        }
        await load();
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!srcTitle.trim()) {
      setNoticeTone('error');
      setNotice('Please enter a source title.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/discord/ai/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          kind: 'source',
          title: srcTitle,
          sourceType: srcType,
          sourceUrl: srcType === 'url' ? srcUrl : undefined,
          rawContent: srcType === 'document' ? srcContent : undefined,
          channelId: srcType === 'pinned_messages' ? srcChannelId : undefined,
        }),
      });
      const data = await res.json();
      setNoticeTone(data.ok ? 'success' : 'error');
      setNotice(data.ok ? `Indexed ${data.indexResult?.chunkCount || 0} chunk(s)!` : data.error || 'Indexing failed');
      if (data.ok) {
        setSrcTitle(''); setSrcUrl(''); setSrcContent('');
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const reindexSource = async (sourceId: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/discord/ai/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, guildId, kind: 'reindex', sourceId }),
      });
      const data = await res.json();
      setNoticeTone(data.ok ? 'success' : 'error');
      setNotice(data.ok ? `Re-indexed ${data.chunkCount} chunk(s)` : data.error || 'Re-index failed');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    acceptLocalFile(e.target.files?.[0]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: noticeTone === 'error' ? '#FEF2F2' : '#ECFDF5',
            border: `1px solid ${noticeTone === 'error' ? '#FECACA' : '#A7F3D0'}`,
            color: noticeTone === 'error' ? '#B91C1C' : '#047857',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      {/* FAQ Manager */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>Verified FAQs ({faqs.length})</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginBottom: 10 }}>
          <input className="un-input" placeholder="Question (e.g. How do I connect?)" value={faqQ} onChange={(e) => setFaqQ(e.target.value)} />
          <input className="un-input" placeholder="Keywords (comma-separated)" value={faqKeywords} onChange={(e) => setFaqKeywords(e.target.value)} />
          <input className="un-input" placeholder="Optional source URL (https://...)" value={faqUrl} onChange={(e) => setFaqUrl(e.target.value)} />
        </div>
        <textarea className="un-input" rows={2} placeholder="Verified answer..." value={faqA} onChange={(e) => setFaqA(e.target.value)} style={{ marginBottom: 8 }} />
        <button type="button" className="un-btn un-btn-primary" disabled={busy} onClick={() => void addFaq()}>+ Add FAQ</button>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}>
          {faqs.map((f) => (
            <div key={f.id} style={{ padding: 10, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: '#3D2B1F' }}>{f.question}</div>
                <div style={{ fontSize: 12.5, color: '#6B5744', marginTop: 2 }}>{f.answer}</div>
                <div style={{ fontSize: 11, color: '#8B7355', marginTop: 4 }}>Used {f.usage_count || 0} time(s){f.source_url ? ` · ${f.source_url}` : ''}</div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5 }} onClick={() => void toggleFaq(f)}>{f.enabled ? 'Disable' : 'Enable'}</button>
                <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5, color: '#B91C1C' }} onClick={() => void deleteItem('faq', f.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Knowledge Sources Manager */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>External &amp; Pinned Knowledge Sources ({sources.length})</div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {(
            [
              { id: 'url', label: 'Public Docs / URL' },
              { id: 'document', label: 'Upload Document / Text' },
              { id: 'pinned_messages', label: 'Channel Pins' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setSrcType(mode.id)}
              style={{
                padding: '7px 14px',
                borderRadius: 10,
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                border: srcType === mode.id ? '1px solid #2A1D13' : '1px solid #E8DFD0',
                background: srcType === mode.id ? '#2A1D13' : '#FAF6EE',
                color: srcType === mode.id ? '#FFFFFF' : '#3D2B1F',
              }}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <input
          className="un-input"
          placeholder={srcType === 'document' ? 'Source title (auto-filled from file name)' : 'Source title'}
          value={srcTitle}
          onChange={(e) => setSrcTitle(e.target.value)}
          style={{ marginBottom: 8 }}
        />

        {srcType === 'url' && (
          <input className="un-input" placeholder="https://docs.example.com/guide" value={srcUrl} onChange={(e) => setSrcUrl(e.target.value)} style={{ marginBottom: 8 }} />
        )}
        {srcType === 'document' && (
          <div style={{ marginBottom: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                acceptLocalFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              style={{
                padding: '16px 14px',
                borderRadius: 12,
                border: `1.5px dashed ${isDraggingFile ? '#C8613D' : '#D5C7B2'}`,
                background: isDraggingFile ? '#FFF5EF' : '#FAF6EE',
                textAlign: 'center',
                cursor: 'pointer',
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json,.html,.htm"
                onChange={handleFileUpload}
                style={{ display: 'none' }}
              />
              <div style={{ fontSize: 13, fontWeight: 600, color: '#3D2B1F' }}>
                Click to choose a file from your device or drag &amp; drop here
              </div>
              <div style={{ fontSize: 11.5, color: '#8B7355', marginTop: 4 }}>
                Supports PDF, DOCX, TXT, MD, CSV, JSON, HTML · up to 5 MB
              </div>
            </div>

            {selectedFile && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 12px',
                  borderRadius: 10,
                  background: '#ECFDF5',
                  border: '1px solid #A7F3D0',
                  fontSize: 12.5,
                  color: '#065F46',
                }}
              >
                <span>
                  <strong>{selectedFile.name}</strong> ({(selectedFile.size / 1024).toFixed(1)} KB) — ready to upload &amp; index
                </span>
                <button
                  type="button"
                  onClick={clearSelectedFile}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#B91C1C',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Remove
                </button>
              </div>
            )}

            <textarea
              className="un-input"
              rows={3}
              placeholder="Or paste documentation, FAQ, or guide text directly..."
              value={srcContent}
              onChange={(e) => setSrcContent(e.target.value)}
            />
          </div>
        )}
        {srcType === 'pinned_messages' && (
          <UnoolSelect
            value={srcChannelId}
            onValueChange={setSrcChannelId}
            aria-label="Source Discord channel"
            searchPlaceholder="Filter channels…"
            placeholder="Select channel…"
            size="md"
            className="mb-2"
            options={availableChannels.map((c) => ({ value: c.id, label: `#${c.name}` }))}
          />
        )}
        <button type="button" className="un-btn un-btn-primary" disabled={busy} onClick={() => void addSource()}>
          {busy ? 'Indexing…' : selectedFile && srcType === 'document' ? 'Upload & Index Document' : 'Add & Index Source'}
        </button>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}>
          {sources.map((s) => (
            <div key={s.id} style={{ padding: 10, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 13, color: '#3D2B1F' }}>{s.title} <span style={{ fontSize: 11, color: '#8B7355' }}>({s.source_type})</span></div>
                <div style={{ fontSize: 11.5, color: s.status === 'failed' ? '#B91C1C' : '#047857' }}>
                  Status: {s.status} · {s.chunk_count || 0} chunk(s){s.last_indexed_at ? ` · Last synced ${new Date(s.last_indexed_at).toLocaleString()}` : ''}
                  {s.last_error ? ` · ${s.last_error}` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  title="Refresh source"
                  aria-label="Refresh source"
                  style={{ padding: '6px', minWidth: 28, height: 28, justifyContent: 'center' }}
                  onClick={() => void reindexSource(s.id)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5, color: '#B91C1C' }} onClick={() => void deleteItem('source', s.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
