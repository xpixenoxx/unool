'use client';

import React, { useCallback, useEffect, useState } from 'react';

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
  const [srcChannelId, setSrcChannelId] = useState(availableChannels[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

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
        setNotice('FAQ added!');
        await load();
      } else setNotice(data.error || 'Failed to add FAQ');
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

  const addSource = async () => {
    if (!srcTitle.trim()) return;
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
      setNotice(data.ok ? `Re-indexed ${data.chunkCount} chunk(s)` : data.error || 'Re-index failed');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setSrcType('document');
    if (!srcTitle) setSrcTitle(file.name);
    setSrcContent(text.slice(0, 120_000));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#047857', fontSize: 13, fontWeight: 600 }}>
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, marginBottom: 8 }}>
          <input className="un-input" placeholder="Source title" value={srcTitle} onChange={(e) => setSrcTitle(e.target.value)} />
          <select className="un-input" value={srcType} onChange={(e) => setSrcType(e.target.value as any)}>
            <option value="url">Public Docs / Help URL</option>
            <option value="document">Paste or Upload Document (.txt/.md/.csv/.json)</option>
            <option value="pinned_messages">Sync Authorized Channel Pins</option>
          </select>
        </div>
        {srcType === 'url' && (
          <input className="un-input" placeholder="https://docs.example.com/guide" value={srcUrl} onChange={(e) => setSrcUrl(e.target.value)} style={{ marginBottom: 8 }} />
        )}
        {srcType === 'document' && (
          <div style={{ marginBottom: 8 }}>
            <input type="file" accept=".txt,.md,.csv,.json" onChange={(e) => void handleFileUpload(e)} style={{ marginBottom: 6, fontSize: 12 }} />
            <textarea className="un-input" rows={3} placeholder="Paste documentation, FAQ, or guide text..." value={srcContent} onChange={(e) => setSrcContent(e.target.value)} />
          </div>
        )}
        {srcType === 'pinned_messages' && (
          <select className="un-input" value={srcChannelId} onChange={(e) => setSrcChannelId(e.target.value)} style={{ marginBottom: 8 }}>
            {availableChannels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
          </select>
        )}
        <button type="button" className="un-btn un-btn-primary" disabled={busy} onClick={() => void addSource()}>Add &amp; Index Source</button>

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
                <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5 }} onClick={() => void reindexSource(s.id)}>Refresh</button>
                <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5, color: '#B91C1C' }} onClick={() => void deleteItem('source', s.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
