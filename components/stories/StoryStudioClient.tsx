'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  BarChart3,
  Calendar,
  CheckCircle2,
  Clapperboard,
  Copy,
  Download,
  FilePlus2,
  Loader2,
  Pencil,
  Redo2,
  Save,
  Send,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  createDefaultStoryEngagementConfig,
  createEmptyStorySlide,
  type AiDesignVariation,
  type SelectedDestination,
  type StoryDestination,
  type StoryDraftStatus,
  type StoryEngagementConfig,
  type StoryJobStatus,
  type StoryLayer,
  type StoryMediaAsset,
  type StorySlide,
  type TextLayer,
} from '@/lib/stories/schemas';
import { getRenderRequirements } from '@/lib/stories/renderer';
import { splitVideoSlide } from '@/lib/stories/mediaFilters';
import { clientStoryRenderer } from '@/lib/stories/clientRenderer';
import type { DestinationValidationResult } from '@/lib/stories/capabilities';
import type { StoryDraftRecord } from '@/lib/stories/storyService';
import { StoryCanvas, type StoryDrawingToolConfig } from './StoryCanvas';
import { StorySlideStrip } from './StorySlideStrip';
import { StoryDestinationPanel, type StoryMetaAccount } from './StoryDestinationPanel';
import { StoryReactionPanel } from './StoryReactionPanel';
import { StoryInspector } from './StoryInspector';

interface StoryStudioClientProps {
  workspaceId: string;
  initialStoryId?: string;
}

const STATUS_BADGE_MAP: Record<StoryDraftStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft saved', cls: 'bg-[#F5EFE2] text-[#3D2B1F]' },
  rendering: { label: 'Rendering…', cls: 'bg-amber-100 text-amber-900' },
  ready: { label: 'Ready to publish', cls: 'bg-emerald-50 text-emerald-800' },
  scheduled: { label: 'Scheduled', cls: 'bg-blue-50 text-blue-800' },
  publishing: { label: 'Publishing…', cls: 'bg-amber-100 text-amber-900' },
  published: { label: 'Published', cls: 'bg-emerald-100 text-emerald-900' },
  partially_published: { label: 'Partially published', cls: 'bg-amber-100 text-amber-900' },
  failed: { label: 'Failed', cls: 'bg-red-100 text-red-900' },
  manual_required: { label: 'Manual action required', cls: 'bg-purple-100 text-purple-900' },
};

const AUTOSAVE_RECOVERY_KEY = 'unool_story_recovery_v1';

export function StoryStudioClient({ workspaceId, initialStoryId }: StoryStudioClientProps) {
  const [drafts, setDrafts] = useState<StoryDraftRecord[]>([]);
  const [activeDraft, setActiveDraft] = useState<StoryDraftRecord | null>(null);
  const [slides, setSlides] = useState<StorySlide[]>([createEmptyStorySlide(0)]);
  const [activeSlideId, setActiveSlideId] = useState<string>('');
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [previewLayerPatch, setPreviewLayerPatch] = useState<{
    layerId: string;
    patch: Partial<StoryLayer>;
  } | null>(null);
  const [title, setTitle] = useState('Untitled Story');
  const [selectedDestinations, setSelectedDestinations] = useState<SelectedDestination[]>([]);
  const [engagementConfig, setEngagementConfig] = useState<StoryEngagementConfig>(
    createDefaultStoryEngagementConfig
  );
  const [accounts, setAccounts] = useState<StoryMetaAccount[]>([]);
  const [mediaLibrary, setMediaLibrary] = useState<StoryMediaAsset[]>([]);
  const [validationResults, setValidationResults] = useState<DestinationValidationResult[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState<{ pct: number; stage: string } | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [showSafeZones, setShowSafeZones] = useState(true);
  const [safeZoneDest, setSafeZoneDest] = useState<StoryDestination>('instagram_story');
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduleInput, setScheduleInput] = useState('');
  const [showManualKit, setShowManualKit] = useState(false);
  const [drawingConfig, setDrawingConfig] = useState<StoryDrawingToolConfig>({
    active: false,
    color: '#FFFFFF',
    strokeWidth: 12,
    brushMode: 'pen',
  });
  const [videoSourceDurationSec, setVideoSourceDurationSec] = useState<number | null>(null);
  const [videoCurrentTimeSec, setVideoCurrentTimeSec] = useState(0);

  // Undo / Redo history stack for slides
  const [historyPast, setHistoryPast] = useState<StorySlide[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<StorySlide[][]>([]);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const activeSlide = useMemo(
    () => slides.find((s) => s.id === activeSlideId) || slides[0],
    [slides, activeSlideId]
  );

  // Drop any unapplied inspector preview and exit draw mode when switching slides
  useEffect(() => {
    setPreviewLayerPatch(null);
    setDrawingConfig((prev) => (prev.active ? { ...prev, active: false } : prev));
    setVideoSourceDurationSec(null);
    setVideoCurrentTimeSec(0);
  }, [activeSlideId]);

  const canvasSlide = useMemo(() => {
    if (!activeSlide || !previewLayerPatch) return activeSlide;
    return {
      ...activeSlide,
      layers: activeSlide.layers.map((layer) => {
        if (layer.id !== previewLayerPatch.layerId) return layer;
        if (layer.type === 'text') {
          const textPatch = previewLayerPatch.patch as Partial<TextLayer>;
          return {
            ...layer,
            ...textPatch,
            style: { ...layer.style, ...(textPatch.style || {}) },
            animation: { ...layer.animation, ...(textPatch.animation || {}) },
          } as StoryLayer;
        }
        return { ...layer, ...previewLayerPatch.patch } as StoryLayer;
      }),
    };
  }, [activeSlide, previewLayerPatch]);

  const pushHistory = useCallback((prevSlides: StorySlide[]) => {
    setHistoryPast((past) => [...past.slice(-49), prevSlides]);
    setHistoryFuture([]);
  }, []);

  const commitSlides = useCallback(
    (updater: (prev: StorySlide[]) => StorySlide[], recordHistory = true) => {
      setSlides((prev) => {
        if (recordHistory) pushHistory(prev);
        return updater(prev);
      });
    },
    [pushHistory]
  );

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    setHistoryPast((p) => p.slice(0, -1));
    setHistoryFuture((f) => [slides, ...f.slice(0, 49)]);
    setSlides(previous);
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((f) => f.slice(1));
    setHistoryPast((p) => [...p.slice(-49), slides]);
    setSlides(next);
  };

  const loadDraftIntoEditor = useCallback((d: StoryDraftRecord) => {
    setActiveDraft(d);
    setTitle(d.title || 'Untitled Story');
    setSelectedDestinations(d.selectedDestinations || []);
    setEngagementConfig(d.engagementConfig || createDefaultStoryEngagementConfig());
    const nextSlides = d.slides && d.slides.length > 0 ? d.slides : [createEmptyStorySlide(0)];
    setSlides(nextSlides);
    setActiveSlideId(nextSlides[0].id);
    setSelectedLayerId(null);
    setHistoryPast([]);
    setHistoryFuture([]);
    setValidationResults([]);
    if (typeof window !== 'undefined' && d.id) {
      window.history.replaceState(null, '', `/dashboard/stories?storyId=${encodeURIComponent(d.id)}`);
    }
  }, []);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    try {
      const [draftsRes, connRes] = await Promise.all([
        fetch('/api/stories', { credentials: 'include' }),
        fetch('/api/platform/connections', { credentials: 'include' }),
      ]);
      if (connRes.ok) {
        const cData = await connRes.json();
        setAccounts(Array.isArray(cData.accounts) ? cData.accounts : []);
      }
      if (draftsRes.ok) {
        const dData = await draftsRes.json();
        const list: StoryDraftRecord[] = Array.isArray(dData.drafts) ? dData.drafts : [];
        let targetDraft: StoryDraftRecord | undefined;

        if (initialStoryId) {
          targetDraft = list.find((d) => d.id === initialStoryId);
          if (!targetDraft) {
            try {
              const singleRes = await fetch(`/api/stories/${encodeURIComponent(initialStoryId)}`, {
                credentials: 'include',
              });
              if (singleRes.ok) {
                const singleData = await singleRes.json();
                if (singleData?.draft) {
                  targetDraft = singleData.draft as StoryDraftRecord;
                }
              }
            } catch {
              // Fall back cleanly to first draft
            }
          }
        }

        const mergedList =
          targetDraft && !list.some((d) => d.id === targetDraft!.id)
            ? [targetDraft, ...list]
            : list;
        setDrafts(mergedList);

        if (targetDraft) {
          loadDraftIntoEditor(targetDraft);
        } else if (mergedList.length > 0) {
          loadDraftIntoEditor(mergedList[0]);
        } else {
          const fresh = createEmptyStorySlide(0);
          setSlides([fresh]);
          setActiveSlideId(fresh.id);
        }
      }
    } catch {
      toast.error('Failed to load Story Studio');
    } finally {
      setLoading(false);
    }
  }, [loadDraftIntoEditor, initialStoryId]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const loadMediaLibrary = useCallback(async () => {
    try {
      const res = await fetch('/api/stories/upload', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setMediaLibrary(Array.isArray(data.assets) ? data.assets : []);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const handleSaveDraft = useCallback(
    async (silent = false, overrideTitle?: string): Promise<StoryDraftRecord | null> => {
      const normalizedTitle = (overrideTitle ?? title).trim() || 'Untitled Story';
      setSaving(true);
      try {
        if (!activeDraft) {
          const res = await fetch('/api/stories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              title: normalizedTitle,
              selectedDestinations,
              engagementConfig,
              slides,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || 'Could not create draft');
          setActiveDraft(data.draft);
          setSlides(data.draft.slides);
          if (data.draft.slides[0]) setActiveSlideId(data.draft.slides[0].id);
          setDrafts((prev) => [data.draft, ...prev.filter((x) => x.id !== data.draft.id)]);
          if (typeof window !== 'undefined' && data.draft.id) {
            window.history.replaceState(
              null,
              '',
              `/dashboard/stories?storyId=${encodeURIComponent(data.draft.id)}`
            );
          }
          if (!silent) toast.success('Draft saved');
          return data.draft;
        } else {
          const res = await fetch(`/api/stories/${activeDraft.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              title: normalizedTitle,
              selectedDestinations,
              engagementConfig,
              slides,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || 'Could not save draft');
          setActiveDraft(data.draft);
          setDrafts((prev) => prev.map((x) => (x.id === data.draft.id ? data.draft : x)));
          if (!silent) toast.success('Draft saved');
          return data.draft;
        }
      } catch (err) {
        if (!silent) toast.error(err instanceof Error ? err.message : 'Save failed');
        return null;
      } finally {
        setSaving(false);
      }
    },
    [activeDraft, title, selectedDestinations, engagementConfig, slides]
  );

  // Local crash recovery + debounced server autosave
  useEffect(() => {
    if (loading || !activeDraft) return;
    try {
      localStorage.setItem(
        `${AUTOSAVE_RECOVERY_KEY}_${workspaceId}_${activeDraft.id}`,
        JSON.stringify({ title, slides, updatedAt: Date.now() })
      );
    } catch {
      // ignore quota
    }
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      handleSaveDraft(true);
    }, 3500);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, slides, selectedDestinations, engagementConfig]);

  const handleUploadFile = async (
    file: File,
    kind: 'source' | 'audio' | 'sticker' | 'rendered'
  ) => {
    const res = await fetch('/api/stories/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        kind,
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        fileSizeBytes: file.size,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.signedUrl) {
      throw new Error(data?.error || 'Failed to prepare upload');
    }

    const putRes = await fetch(data.signedUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!putRes.ok) {
      throw new Error('Failed to upload file to storage. Check R2 CORS settings.');
    }

    setMediaLibrary((prev) => [data.asset, ...prev]);
    return data.asset as {
      id: string;
      url: string;
      filename: string;
      mimeType: string;
      durationSeconds?: number | null;
    };
  };

  const handleCreateNewDraft = async () => {
    try {
      const res = await fetch('/api/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ title: 'Untitled Story', slides: [createEmptyStorySlide(0)] }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to create draft');
      setDrafts((prev) => [data.draft, ...prev]);
      loadDraftIntoEditor(data.draft);
      toast.success('New Story draft created — enter a title!');
      setTimeout(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      }, 50);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create draft');
    }
  };

  const handleDuplicateOrTemplate = async (asTemplate: boolean) => {
    const saved = await handleSaveDraft(true);
    if (!saved) return;
    try {
      const res = await fetch(`/api/stories/${saved.id}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ asTemplate, templateName: asTemplate ? title : undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Operation failed');
      setDrafts((prev) => [data.draft, ...prev]);
      toast.success(asTemplate ? 'Saved as reusable template!' : 'Story duplicated!');
      if (!asTemplate) loadDraftIntoEditor(data.draft);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleRenderAllSlides = async (options?: {
    draftId?: string;
    onlyUnrendered?: boolean;
    sourceSlides?: StorySlide[];
  }): Promise<{ ok: boolean; slides: StorySlide[] }> => {
    const baseSlides = options?.sourceSlides ?? slides;
    const targetDraftId = options?.draftId ?? activeDraft?.id;
    setRendering(true);
    try {
      const updatedSlides = [...baseSlides];
      let renderedCount = 0;

      for (let i = 0; i < updatedSlides.length; i++) {
        const s = updatedSlides[i];
        const isAlreadyRendered = s.renderStatus === 'ready' && Boolean(s.renderedUrl);
        if (options?.onlyUnrendered && isAlreadyRendered) {
          continue;
        }

        const req = getRenderRequirements(s);
        setRenderProgress({ pct: 0, stage: `Slide ${i + 1}/${updatedSlides.length}: preparing (${req.outputFormat})…` });

        const output = await clientStoryRenderer.renderSlide(s, {
          onProgress: (pct, stage) =>
            setRenderProgress({ pct, stage: `Slide ${i + 1}/${updatedSlides.length}: ${stage}` }),
        });

        if (!output.blob) throw new Error(`Slide ${i + 1} did not return media data.`);

        const ext = output.mimeType.includes('mp4')
          ? 'mp4'
          : output.mimeType.includes('webm')
            ? 'webm'
            : 'jpg';
        const file = new File([output.blob], `story-slide-${i + 1}-${Date.now()}.${ext}`, {
          type: output.mimeType,
        });
        const uploaded = await handleUploadFile(file, 'rendered');

        updatedSlides[i] = {
          ...s,
          renderedAssetId: uploaded.id,
          renderedUrl: uploaded.url,
          renderedMimeType: output.mimeType,
          renderStatus: 'ready',
          renderError: output.warning || null,
        };
        renderedCount++;

        if (output.warning) {
          toast.warning(`Slide ${i + 1}: ${output.warning}`);
        }
      }

      setSlides(updatedSlides);
      if (targetDraftId && renderedCount > 0) {
        const patchRes = await fetch(`/api/stories/${targetDraftId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            title: title.trim() || 'Untitled Story',
            selectedDestinations,
            engagementConfig,
            slides: updatedSlides,
          }),
        });
        if (!patchRes.ok) {
          const patchData = await patchRes.json().catch(() => ({}));
          throw new Error(patchData?.error || 'Failed to save rendered slides');
        }
        const patchData = await patchRes.json();
        if (patchData.draft) {
          setActiveDraft(patchData.draft);
          setDrafts((prev) => prev.map((x) => (x.id === patchData.draft.id ? patchData.draft : x)));
        }
      }
      if (renderedCount > 0) {
        toast.success('All slides rendered and ready to publish!');
      }
      return { ok: true, slides: updatedSlides };
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Rendering failed');
      return { ok: false, slides: baseSlides };
    } finally {
      setRendering(false);
      setRenderProgress(null);
    }
  };

  const handleValidate = async () => {
    const saved = await handleSaveDraft(true);
    if (!saved) return;
    setValidating(true);
    try {
      const res = await fetch(`/api/stories/${saved.id}/validate`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Validation failed');
      setValidationResults(data.results || []);
      toast.success('Validation complete');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Validation failed');
    } finally {
      setValidating(false);
    }
  };

  const handlePublish = async (destinationFilter?: StoryDestination[]) => {
    const saved = await handleSaveDraft(true);
    if (!saved) return;

    const needsRender = slides.some((s) => s.renderStatus !== 'ready' || !s.renderedUrl);
    if (needsRender) {
      toast.info('Rendering slides before publishing…');
      const rendered = await handleRenderAllSlides({
        draftId: saved.id,
        onlyUnrendered: true,
        sourceSlides: slides,
      });
      if (!rendered.ok) {
        return;
      }
    }

    setPublishing(true);
    try {
      const res = await fetch(`/api/stories/${saved.id}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ destinationFilter }),
      });
      const data = await res.json();
      const updatedRes = await fetch(`/api/stories/${saved.id}`, { credentials: 'include' });
      if (updatedRes.ok) {
        const uData = await updatedRes.json();
        setActiveDraft(uData.draft);
        setDrafts((prev) => prev.map((x) => (x.id === uData.draft.id ? uData.draft : x)));
      }
      if (data.status === 'published') {
        const igJobs = Array.isArray(data.jobs)
          ? data.jobs.filter((j: any) => j.status === 'published' && j.responseMetadata?.publishedUsername)
          : [];
        const acctSuffix = igJobs.length > 0
          ? ` to ${igJobs.map((j: any) => `@${j.responseMetadata.publishedUsername}`).join(', ')}`
          : '';
        toast.success(`Story published${acctSuffix}!`);
      } else if (data.status === 'partially_published') {
        toast.warning('Published to one destination; check the other destination error details.');
      } else {
        toast.error(data.error || 'Story publishing failed. Check destination validation & errors.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Publishing failed');
    } finally {
      setPublishing(false);
    }
  };

  const handleSchedule = async () => {
    if (!scheduleInput) {
      toast.error('Pick a future date and time');
      return;
    }
    const iso = new Date(scheduleInput).toISOString();
    const saved = await handleSaveDraft(true);
    if (!saved) return;

    const needsRender = slides.some((s) => s.renderStatus !== 'ready' || !s.renderedUrl);
    if (needsRender) {
      toast.info('Rendering slides before scheduling…');
      const rendered = await handleRenderAllSlides({
        draftId: saved.id,
        onlyUnrendered: true,
        sourceSlides: slides,
      });
      if (!rendered.ok) {
        return;
      }
    }

    try {
      const res = await fetch(`/api/stories/${saved.id}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ scheduledAt: iso }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not schedule Story');
      setActiveDraft(data.draft);
      setShowScheduleModal(false);
      toast.success('Story scheduled!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Scheduling failed');
    }
  };

  const updateActiveSlide = (patch: Partial<StorySlide>) => {
    const visualKeys = [
      'sourceMediaUrl',
      'sourceMediaAssetId',
      'sourceMediaType',
      'mediaTransform',
      'backgroundColor',
      'backgroundTreatment',
      'durationSeconds',
      'audioConfig',
      'transition',
    ];
    const invalidatesRender =
      !('renderedUrl' in patch) &&
      !('renderStatus' in patch) &&
      visualKeys.some((k) => k in patch);
    commitSlides((prev) =>
      prev.map((s) =>
        s.id === activeSlide.id
          ? {
              ...s,
              ...patch,
              ...(invalidatesRender
                ? { renderedUrl: null, renderedMimeType: null, renderStatus: 'idle' as const }
                : {}),
            }
          : s
      )
    );
  };

  const addLayerToActive = (layer: StoryLayer) => {
    commitSlides((prev) =>
      prev.map((s) =>
        s.id === activeSlide.id
          ? { ...s, layers: [...s.layers, layer], renderedUrl: null, renderStatus: 'idle' }
          : s
      )
    );
    setSelectedLayerId(layer.id);
  };

  const updateLayerOnActive = useCallback(
    (id: string, patch: Partial<StoryLayer>, recordHistory = false) => {
      commitSlides(
        (prev) =>
          prev.map((s) =>
            s.id === activeSlide?.id
              ? {
                  ...s,
                  layers: s.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as StoryLayer) : l)),
                  renderedUrl: null,
                  renderStatus: 'idle',
                }
              : s
          ),
        recordHistory
      );
    },
    [activeSlide?.id, commitSlides]
  );

  const deleteLayerOnActive = (id: string) => {
    commitSlides((prev) =>
      prev.map((s) =>
        s.id === activeSlide.id
          ? { ...s, layers: s.layers.filter((l) => l.id !== id), renderedUrl: null, renderStatus: 'idle' }
          : s
      )
    );
    if (selectedLayerId === id) setSelectedLayerId(null);
  };

  const duplicateLayerOnActive = (id: string) => {
    const target = activeSlide.layers.find((l) => l.id === id);
    if (!target) return;
    const copy: StoryLayer = {
      ...target,
      id: `${target.type}-${Date.now()}`,
      x: target.x + 28,
      y: target.y + 28,
      zIndex: target.zIndex + 1,
    };
    addLayerToActive(copy);
  };

  const reorderLayerOnActive = (id: string, dir: 'up' | 'down' | 'front' | 'back') => {
    commitSlides((prev) =>
      prev.map((s) => {
        if (s.id !== activeSlide.id) return s;
        const maxZ = s.layers.reduce((m, l) => Math.max(m, l.zIndex), 1);
        const minZ = s.layers.reduce((m, l) => Math.min(m, l.zIndex), 1);
        return {
          ...s,
          layers: s.layers.map((l) => {
            if (l.id !== id) return l;
            if (dir === 'up') return { ...l, zIndex: l.zIndex + 1 };
            if (dir === 'down') return { ...l, zIndex: Math.max(0, l.zIndex - 1) };
            if (dir === 'front') return { ...l, zIndex: maxZ + 1 };
            return { ...l, zIndex: Math.max(0, minZ - 1) };
          }),
        };
      })
    );
  };

  const applyAiVariation = (variation: AiDesignVariation, applyToAll = false) => {
    commitSlides((prev) =>
      prev.map((s) => {
        if (!applyToAll && s.id !== activeSlide.id) return s;
        return {
          ...s,
          backgroundColor: variation.backgroundColor,
          backgroundTreatment: variation.backgroundTreatment || { mode: 'solid' },
          mediaTransform: { ...s.mediaTransform, fit: variation.mediaFit },
          layers: variation.layers.map((l, idx) => ({
            ...l,
            id: `${l.id}-${Date.now()}-${idx}`,
          })),
          renderedUrl: null,
          renderStatus: 'idle',
        };
      })
    );
    toast.success(applyToAll ? `Applied "${variation.name}" to all slides` : `Applied "${variation.name}" — edit any layer freely!`);
  };

  const handleSplitVideoSlide = (splitAtSec: number) => {
    if (!activeSlide) return;
    const result = splitVideoSlide(
      slides,
      activeSlide.id,
      splitAtSec,
      videoSourceDurationSec ?? undefined
    );
    if (!result) {
      toast.error('Move trim/split point away from the clip edges before splitting.');
      return;
    }
    commitSlides(() => result.slides);
    setActiveSlideId(result.secondSlideId);
    setSelectedLayerId(null);
    toast.success('Split clip into 2 slides!');
  };

  const handleClearDrawings = () => {
    if (!activeSlide) return;
    commitSlides((prev) =>
      prev.map((s) =>
        s.id === activeSlide.id
          ? {
              ...s,
              layers: s.layers.filter((l) => l.type !== 'drawing'),
              renderedUrl: null,
              renderStatus: 'idle',
            }
          : s
      )
    );
    toast.success('Cleared freehand drawings on this slide.');
  };

  const jobStatusesBySlideId = useMemo(() => {
    const map: Record<string, StoryJobStatus[]> = {};
    for (const j of activeDraft?.publishJobs || []) {
      map[j.storySlideId] = [...(map[j.storySlideId] || []), j.status];
    }
    return map;
  }, [activeDraft?.publishJobs]);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#C8613D]" />
      </div>
    );
  }

  const statusMeta = STATUS_BADGE_MAP[activeDraft?.status || 'draft'];

  return (
    <div className="max-w-[1480px] mx-auto px-3 sm:px-6 py-4 space-y-4">
      {/* Top Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E6DDD0] bg-[#FFFDF9]/95 backdrop-blur-md px-4 py-3 shadow-[0_2px_14px_rgba(35,28,22,0.04)]">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#D96B43] to-[#B24A27] text-white flex items-center justify-center shrink-0 shadow-sm shadow-[#C8613D]/25">
            <Clapperboard className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-transparent hover:border-[#E6DDD0] hover:bg-[#FAF7F2]/80 focus-within:border-[#C8613D] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#C8613D]/15 px-2.5 py-0.5 -ml-2.5 transition-all w-full max-w-sm">
              <input
                ref={titleInputRef}
                value={title}
                onChange={(e) => {
                  const next = e.target.value;
                  setTitle(next);
                  if (activeDraft) {
                    setDrafts((prev) =>
                      prev.map((d) =>
                        d.id === activeDraft.id
                          ? { ...d, title: next.trim() || 'Untitled Story' }
                          : d
                      )
                    );
                  }
                }}
                onBlur={() => {
                  const trimmed = title.trim() || 'Untitled Story';
                  if (trimmed !== title) setTitle(trimmed);
                  if (activeDraft && trimmed !== activeDraft.title) {
                    void handleSaveDraft(true, trimmed);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                maxLength={160}
                placeholder="Add a story title..."
                data-testid="story-title-input"
                className="text-sm sm:text-[17px] font-bold tracking-tight text-[#231C16] placeholder:text-[#9A8C7E] placeholder:font-medium bg-transparent outline-none truncate flex-1 min-w-0"
                aria-label="Story title"
              />
              <button
                type="button"
                onClick={() => {
                  titleInputRef.current?.focus();
                  titleInputRef.current?.select();
                }}
                title="Edit story title"
                aria-label="Edit story title"
                className="p-1 rounded-lg text-[#9A8C7E] hover:text-[#C8613D] hover:bg-[#F5EFE6] transition-colors cursor-pointer shrink-0"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide uppercase ${statusMeta.cls}`}>
                {statusMeta.label}
              </span>
              <Link
                href="/dashboard/signal?view=stories"
                data-testid="story-history-signal-link"
                className="inline-flex items-center gap-1 rounded-full bg-[#FAF6F0] border border-[#E6DDD0] px-2 py-0.5 text-[10px] font-semibold text-[#C8613D] hover:bg-[#FCEEE8] hover:border-[#C8613D]/40 transition-colors"
              >
                <BarChart3 className="w-3 h-3" />
                <span>History in Signal</span>
              </Link>
              {saving && (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#7A6B60]">
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-[#C8613D]" />
                  Autosaving…
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Group 1: Draft switcher + New */}
          <div className="flex items-center gap-1.5">
            <select
              value={activeDraft?.id || ''}
              onChange={(e) => {
                const found = drafts.find((d) => d.id === e.target.value);
                if (found) loadDraftIntoEditor(found);
              }}
              className="rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] hover:border-[#C8B7A6] px-2.5 py-1.5 text-xs font-semibold text-[#3D2B1F] max-w-[164px] outline-none focus:border-[#C8613D] transition-colors cursor-pointer"
              aria-label="Switch Story draft"
            >
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.isTemplate ? '★ ' : ''}
                  {d.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleCreateNewDraft}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-semibold text-[#3D2B1F] hover:bg-[#F1E8DA] transition-colors cursor-pointer"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New</span>
            </button>
          </div>

          <span className="h-5 w-px bg-[#E6DDD0] hidden xl:block" aria-hidden="true" />

          {/* Group 2: Segmented Undo | Redo */}
          <div className="inline-flex rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] divide-x divide-[#E2D8C8] overflow-hidden">
            <button
              type="button"
              onClick={handleUndo}
              disabled={historyPast.length === 0}
              title="Undo"
              aria-label="Undo"
              className="p-1.5 text-[#3D2B1F] hover:bg-[#F1E8DA] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={historyFuture.length === 0}
              title="Redo"
              aria-label="Redo"
              className="p-1.5 text-[#3D2B1F] hover:bg-[#F1E8DA] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="h-5 w-px bg-[#E6DDD0] hidden xl:block" aria-hidden="true" />

          {/* Group 3: Template & Save */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleDuplicateOrTemplate(true)}
              title="Save as template"
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-semibold text-[#3D2B1F] hover:bg-[#F1E8DA] transition-colors cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Template</span>
            </button>

            <button
              type="button"
              onClick={() => handleSaveDraft(false)}
              disabled={saving}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E2D8C8] bg-[#FAF6F0] px-2.5 py-1.5 text-xs font-semibold text-[#3D2B1F] hover:bg-[#F1E8DA] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save</span>
            </button>
          </div>

          <span className="h-5 w-px bg-[#E6DDD0] hidden xl:block" aria-hidden="true" />

          {/* Group 4: Primary Publish Cluster */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleRenderAllSlides()}
              disabled={rendering}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#231C16] hover:bg-black px-3 py-1.5 text-xs font-bold text-white shadow-sm disabled:opacity-60 transition-all cursor-pointer"
            >
              {rendering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-amber-300" />}
              <span>{rendering ? 'Rendering…' : 'Render Slides'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowScheduleModal(true)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#C8613D]/60 bg-white text-[#C8613D] hover:bg-[#FCEEE8] px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer"
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Schedule</span>
            </button>

            <button
              type="button"
              onClick={() => handlePublish()}
              disabled={publishing || selectedDestinations.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#C8613D] to-[#B24B29] hover:from-[#BA5734] hover:to-[#9F4121] px-4 py-1.5 text-xs font-bold text-white shadow-sm shadow-[#C8613D]/25 disabled:opacity-50 transition-all cursor-pointer"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Publish</span>
            </button>
          </div>
        </div>
      </div>

      {/* Render Progress Banner */}
      {renderProgress && (
        <div className="rounded-2xl border border-amber-200/90 bg-gradient-to-r from-amber-50 to-[#FFF7EC] px-4 py-2.5 space-y-1.5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-amber-950">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C8613D]" />
              {renderProgress.stage}
            </span>
            <span className="font-mono tabular-nums">{renderProgress.pct}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-amber-200/70 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#D96B43] to-[#B24A27] transition-all duration-300"
              style={{ width: `${renderProgress.pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Main 3-Pane Studio Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Destinations & Publish Job Results */}
        <div className="lg:col-span-3 space-y-3 order-2 lg:order-1">
          <StoryDestinationPanel
            accounts={accounts}
            selectedDestinations={selectedDestinations}
            onChangeDestinations={setSelectedDestinations}
            validationResults={validationResults}
            validating={validating}
            onValidate={handleValidate}
            onPublishValidOnly={(dest) => handlePublish([dest])}
            onOpenManualKit={() => setShowManualKit(true)}
          />

          {/* Per-destination / per-slide job outcome tracker (right under Destinations for visibility) */}
          {activeDraft && activeDraft.publishJobs && activeDraft.publishJobs.length > 0 && (
            <div className="rounded-2xl border border-[#E6DDD0] bg-[#FFFDF9] p-4 space-y-2.5 shadow-[0_2px_10px_rgba(35,28,22,0.03)]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="block text-[9px] font-bold uppercase tracking-wider text-[#9A8C7E]">
                    Delivery
                  </span>
                  <h4 className="text-sm font-bold text-[#231C16] leading-tight">Publishing Status</h4>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E6DDD0] text-[10px] font-bold text-[#6E5A48] tabular-nums">
                  {activeDraft.publishJobs.length} job{activeDraft.publishJobs.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="space-y-2">
                {[...activeDraft.publishJobs]
                  .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
                  .slice(0, 4)
                  .map((job) => {
                    const meta = job.responseMetadata || {};
                    const publishedUsername =
                      typeof meta.publishedUsername === 'string' ? meta.publishedUsername : null;
                    const verifiedOnPlatform = meta.verifiedOnPlatform === true;
                    return (
                      <div key={job.id} className="rounded-xl border border-[#E8E0D4] bg-white p-3 text-[11px] space-y-1.5">
                        <div className="flex items-center justify-between gap-2 font-bold">
                          <span className="truncate text-[#231C16]">
                            {job.destination === 'instagram_story' ? 'Instagram Story' : 'Facebook Story'}
                            {publishedUsername ? ` · @${publishedUsername}` : ''}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wide shrink-0 ${
                              job.status === 'published'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : job.status === 'failed'
                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {job.status}
                          </span>
                        </div>
                        {job.errorMessage && <p className="text-[10px] text-red-700 leading-snug">{job.errorMessage}</p>}
                        {job.status === 'published' && (
                          <div className="space-y-1.5 pt-0.5">
                            <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {verifiedOnPlatform ? 'Verified on Instagram' : 'Published'}
                              {job.publishedAt
                                ? ` · ${new Date(job.publishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                                : ''}
                            </p>
                            {job.platformMediaId && (
                              <p className="text-[9.5px] text-[#7A6B60] font-mono bg-[#FAF7F2] rounded-md px-2 py-0.5 truncate border border-[#EFE8DC]">
                                ID: {job.platformMediaId}
                              </p>
                            )}
                            {job.platformPermalink && (
                              <a
                                href={job.platformPermalink}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg bg-[#FCEEE8] text-[#C8613D] hover:bg-[#F9DED3] px-2.5 py-1 text-[10px] font-bold transition-colors"
                              >
                                Open Story ↗
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          <StoryReactionPanel
            config={engagementConfig}
            onChange={setEngagementConfig}
            hasInstagramDestination={selectedDestinations.some(
              (d) => d.destination === 'instagram_story'
            )}
          />
        </div>

        {/* Center: 9:16 Interactive Canvas + Slide Strip */}
        <div className="lg:col-span-5 flex flex-col items-center gap-4 order-1 lg:order-2">
          {drawingConfig.active && (
            <div className="w-full flex items-center justify-between gap-2 rounded-xl border border-[#C8613D]/40 bg-[#FCEEE8] px-3.5 py-2 text-xs text-[#8C391E]">
              <span className="font-semibold">
                Drawing mode active ({drawingConfig.brushMode}) — drag on screen to sketch
              </span>
              <button
                type="button"
                onClick={() => setDrawingConfig((prev) => ({ ...prev, active: false }))}
                className="rounded-lg bg-[#C8613D] text-white px-2.5 py-1 text-[11px] font-bold hover:bg-[#B24B29] cursor-pointer"
              >
                Done
              </button>
            </div>
          )}
          {activeSlide && (
            <StoryCanvas
              slide={canvasSlide}
              allSlides={slides}
              selectedLayerId={selectedLayerId}
              onSelectLayer={setSelectedLayerId}
              onUpdateLayer={updateLayerOnActive}
              showSafeZones={showSafeZones}
              safeZoneDestination={safeZoneDest}
              onToggleSafeZones={() => setShowSafeZones((v) => !v)}
              onChangeSafeZoneDest={setSafeZoneDest}
              drawingConfig={drawingConfig}
              onCommitDrawingLayer={(layer) => addLayerToActive(layer)}
              onVideoDurationLoaded={setVideoSourceDurationSec}
              onVideoTimeUpdate={setVideoCurrentTimeSec}
            />
          )}
          <div className="w-full">
            <StorySlideStrip
              slides={slides}
              activeSlideId={activeSlide?.id || ''}
              jobStatusesBySlideId={jobStatusesBySlideId}
              onSelectSlide={(id) => {
                setActiveSlideId(id);
                setSelectedLayerId(null);
              }}
              onAddSlide={() => {
                const next = createEmptyStorySlide(slides.length);
                commitSlides((prev) => [...prev, next]);
                setActiveSlideId(next.id);
              }}
              onDuplicateSlide={(id) => {
                const src = slides.find((s) => s.id === id);
                if (!src) return;
                const copy: StorySlide = {
                  ...src,
                  id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  orderIndex: slides.length,
                  renderedUrl: null,
                  renderStatus: 'idle',
                };
                commitSlides((prev) => [...prev, copy]);
                setActiveSlideId(copy.id);
              }}
              onRemoveSlide={(id) => {
                if (slides.length <= 1) return;
                const remaining = slides.filter((s) => s.id !== id).map((s, i) => ({ ...s, orderIndex: i }));
                commitSlides(() => remaining);
                if (activeSlideId === id) setActiveSlideId(remaining[0].id);
              }}
              onReorderSlides={(fromIdx, toIdx) => {
                commitSlides((prev) => {
                  const arr = [...prev];
                  const [moved] = arr.splice(fromIdx, 1);
                  arr.splice(toIdx, 0, moved);
                  return arr.map((s, i) => ({ ...s, orderIndex: i }));
                });
              }}
              onApplyStyleToAll={() => {
                if (!activeSlide) return;
                commitSlides((prev) =>
                  prev.map((s) => ({
                    ...s,
                    backgroundColor: activeSlide.backgroundColor,
                    backgroundTreatment: activeSlide.backgroundTreatment,
                  }))
                );
                toast.success('Copied background style to all slides');
              }}
            />
          </div>
        </div>

        {/* Right: Tabbed Inspector */}
        <div className="lg:col-span-4 order-3">
          {activeSlide && (
            <StoryInspector
              slide={activeSlide}
              selectedLayerId={selectedLayerId}
              mediaLibrary={mediaLibrary}
              onLoadMediaLibrary={loadMediaLibrary}
              onUpdateSlide={updateActiveSlide}
              onAddLayer={addLayerToActive}
              onUpdateLayer={updateLayerOnActive}
              onDeleteLayer={deleteLayerOnActive}
              onDuplicateLayer={duplicateLayerOnActive}
              onReorderLayer={reorderLayerOnActive}
              onSelectLayer={setSelectedLayerId}
              onApplyAiVariation={applyAiVariation}
              onPreviewLayerChange={setPreviewLayerPatch}
              onUploadFile={handleUploadFile}
              videoSourceDurationSec={videoSourceDurationSec}
              videoCurrentTimeSec={videoCurrentTimeSec}
              onSplitVideoSlide={handleSplitVideoSlide}
              drawingConfig={drawingConfig}
              onChangeDrawingConfig={setDrawingConfig}
              onClearDrawings={handleClearDrawings}
            />
          )}
        </div>
      </div>

      {/* Schedule Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-[1100] bg-[#1A1612]/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[#FFFDF9] border border-[#E6DDD0] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <span className="block text-[9px] font-bold uppercase tracking-wider text-[#9A8C7E]">Timing</span>
                <h3 className="text-base font-bold text-[#231C16]">Schedule Story</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="p-1.5 rounded-lg text-[#7A6B60] hover:bg-[#F5EFE6] hover:text-[#231C16] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block text-xs font-semibold text-[#3D2B1F]">
              Publish date &amp; time
              <input
                type="datetime-local"
                value={scheduleInput}
                onChange={(e) => setScheduleInput(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[#DDD2C0] bg-white px-3 py-2 text-xs focus:outline-none focus:border-[#C8613D] focus:ring-2 focus:ring-[#C8613D]/15"
              />
            </label>
            <p className="text-[11px] text-[#7A6B60] leading-relaxed">
              Uses Unool&apos;s QStash scheduler with destination re-validation and idempotent retries.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setShowScheduleModal(false)} className="rounded-xl border border-[#DDD2C0] px-3.5 py-2 text-xs font-semibold text-[#3D2B1F] hover:bg-[#FAF6F0] cursor-pointer">Cancel</button>
              <button type="button" onClick={handleSchedule} className="rounded-xl bg-gradient-to-r from-[#C8613D] to-[#B24B29] text-white px-4 py-2 text-xs font-bold shadow-sm shadow-[#C8613D]/25 cursor-pointer">Confirm Schedule</button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Publishing Kit Modal */}
      {showManualKit && (
        <div className="fixed inset-0 z-[1100] bg-[#1A1612]/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#FFFDF9] border border-[#E6DDD0] p-5 space-y-3.5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <span className="block text-[9px] font-bold uppercase tracking-wider text-[#9A8C7E]">Export</span>
                <h3 className="text-base font-bold text-[#231C16]">Manual Publishing Kit</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowManualKit(false)}
                className="p-1.5 rounded-lg text-[#7A6B60] hover:bg-[#F5EFE6] hover:text-[#231C16] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#6E5A48] leading-relaxed">
              Use this when adding native Instagram/Facebook interactive stickers (polls, quizzes, link stickers, music stickers, or AR effects) that Meta does not expose through the publishing API.
            </p>
            <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
              {slides.map((s, idx) => (
                <div key={s.id} className="flex items-center justify-between rounded-xl border border-[#E8E0D4] bg-white px-3 py-2.5 text-xs">
                  <span className="font-semibold text-[#231C16]">
                    Slide {idx + 1}{' '}
                    <span className={`font-normal ${s.renderStatus === 'ready' ? 'text-emerald-700' : 'text-[#7A6B60]'}`}>
                      ({s.renderStatus === 'ready' ? 'Rendered' : 'Not rendered'})
                    </span>
                  </span>
                  {s.renderedUrl ? (
                    <a
                      href={s.renderedUrl}
                      download={`unool-story-slide-${idx + 1}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-[#FCEEE8] px-2.5 py-1 text-[11px] font-bold text-[#C8613D] hover:bg-[#F9DED3] transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </a>
                  ) : (
                    <span className="text-[10px] text-[#7A6B60]">Click Render Slides first</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
