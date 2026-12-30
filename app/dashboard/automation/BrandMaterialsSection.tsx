'use client';

import React, { useState, useEffect, useRef } from 'react';
import { FeatureDiscoveryCallout, useFeatureHint } from './FeatureDiscoveryCallout';
import { UnoolSelect } from '@/components/ui/unool-select';
import {
  ExternalLink,
  Copy,
  Check,
  Upload,
  FileText,
  Image as ImageIcon,
  File,
  Globe,
  Plus,
  Trash2,
  Layers,
  X,
  Loader2,
  Share2,
  AlignLeft,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clipboard,
  PenTool,
  Type,
  Eye,
  ArrowRight,
  Database,
  Package,
  Palette,
  Instagram,
  Search,
  Calendar,
  Link as LinkIcon,
  RotateCw,
  CheckCircle2,
} from 'lucide-react';

export interface MaterialItem {
  id: string;
  type: 'image' | 'pdf' | 'doc' | 'website' | 'text' | 'page';
  title: string;
  description?: string;
  content?: string; // Rich text / notes / specs
  url?: string;
  thumbnailUrl?: string;
  category?: string;
  size?: string;
  order?: number;
}

export interface InstagramPostItem {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
}

export interface BrandMaterialsFunnelState {
  capture_email: boolean;
  capture_phone: boolean;
  capture_prompt: string;
  send_email_delivery: boolean;
  require_follow: boolean;
  nudge_enabled: boolean;
}

const DEFAULT_FUNNEL_STATE: BrandMaterialsFunnelState = {
  capture_email: false,
  capture_phone: false,
  capture_prompt: 'Drop your best email below and I will send your permanent copy right away 👇',
  send_email_delivery: false,
  require_follow: false,
  nudge_enabled: false,
};

export interface BrandMaterialsPageData {
  id?: string;
  slug?: string;
  title: string;
  tagline?: string;
  description?: string;
  materials: MaterialItem[];
  linked_posts?: any[];
  theme?: {
    accentColor?: string;
    template?: string;
    linked_posts?: any[];
    funnel?: Partial<BrandMaterialsFunnelState> | null;
  };
  is_published?: boolean;
}

interface BrandMaterialsSectionProps {
  workspaceId: string;
  userId: string;
  onLinkCreated?: (url: string) => void;
  currentLinkUrl?: string | null;
  platform?: 'instagram' | 'facebook';
}

const FacebookGlyph = ({ size = 16, style }: { size?: number; style?: React.CSSProperties }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={style} aria-hidden="true">
    <path d="M22 12c0-5.523-4.477-10-10-10S2 6.477 2 12c0 4.991 3.657 9.128 8.438 9.878v-6.987h-2.54V12h2.54V9.797c0-2.506 1.492-3.89 3.777-3.89 1.094 0 2.238.195 2.238.195v2.46h-1.26c-1.243 0-1.63.771-1.63 1.562V12h2.773l-.443 2.89h-2.33v6.988C18.343 21.128 22 16.991 22 12z" />
  </svg>
);

// Clean helper for masking Cloudflare URLs
export function maskCloudflareUrl(url?: string | null): string {
  if (!url) return '';
  const matchR2Dev = url.match(/https?:\/\/[^/]+\.r2\.dev\/(.+)$/);
  if (matchR2Dev) return `/api/media/${matchR2Dev[1]}`;
  const matchR2Storage = url.match(/https?:\/\/[^/]+\.r2\.cloudflarestorage\.com\/[^/]+\/(.+)$/);
  if (matchR2Storage) return `/api/media/${matchR2Storage[1]}`;
  return url;
}

// Clean query string generator for an item (without mentioning query string in UI)
export function getItemQueryParam(item?: MaterialItem | null): string {
  if (!item) return '';
  const clean = encodeURIComponent(
    (item.title || 'asset')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, 40)
  );
  return `item=${clean}`;
}

export default function BrandMaterialsSection({
  workspaceId,
  userId,
  onLinkCreated,
  currentLinkUrl,
  platform = 'instagram',
}: BrandMaterialsSectionProps) {
  const isFacebook = platform === 'facebook';
  const platformLabel = isFacebook ? 'Facebook' : 'Instagram';
  const accentHex = isFacebook ? '#1877F2' : '#E1306C';
  const accentBg = isFacebook ? '#EFF6FF' : '#FDF2F8';
  const accentBorder = isFacebook ? '#BFDBFE' : '#FBCFE8';
  const postsApiPath = isFacebook ? '/api/facebook/posts' : '/api/instagram/posts';
  const renderPlatformIcon = (size: number, style?: React.CSSProperties) =>
    isFacebook ? <FacebookGlyph size={size} style={style} /> : <Instagram size={size} style={style} />;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [copiedContentId, setCopiedContentId] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  // Multi-page state
  const [pages, setPages] = useState<BrandMaterialsPageData[]>([]);
  const [activePageSlug, setActivePageSlug] = useState<string>('showcase');
  const [isCreatingNewPage, setIsCreatingNewPage] = useState<boolean>(false);

  // Page state
  const [subdomain, setSubdomain] = useState<string>('user');
  const [internalSlug, setInternalSlug] = useState<string>('showcase');
  const [title, setTitle] = useState<string>('');
  const [tagline, setTagline] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('auto');
  const [liveTemplateName, setLiveTemplateName] = useState<string>('The Voice');
  const [funnel, setFunnel] = useState<BrandMaterialsFunnelState>(DEFAULT_FUNNEL_STATE);

  // Instagram connection & linked published posts state
  const [publishedPosts, setPublishedPosts] = useState<InstagramPostItem[]>([]);
  const [loadingPosts, setLoadingPosts] = useState<boolean>(false);
  const [isInstagramConnected, setIsInstagramConnected] = useState<boolean>(false);
  const [instagramUsername, setInstagramUsername] = useState<string>('');
  const [linkedPostIds, setLinkedPostIds] = useState<string[]>([]);
  const brandMaterialsHint = useFeatureHint(
    workspaceId,
    'brand_materials',
    !loading && (pages.length > 0 || materials.length > 0)
  );
  const [postSearchQuery, setPostSearchQuery] = useState<string>('');
  const [manualPostUrl, setManualPostUrl] = useState<string>('');
  const [savingPostLinks, setSavingPostLinks] = useState<boolean>(false);
  const [postLinkSavedToast, setPostLinkSavedToast] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; code?: string } | null>(null);

  // Inline Add Material Box (replaces modal popup)
  const [addBoxOpen, setAddBoxOpen] = useState(false);
  const [matType, setMatType] = useState<'image' | 'text' | 'pdf' | 'doc' | 'website'>('image');
  const [matTitle, setMatTitle] = useState('');
  const [matUrl, setMatUrl] = useState('');
  const [matDesc, setMatDesc] = useState('');
  const [matContent, setMatContent] = useState('');
  const [matCategory, setMatCategory] = useState('');
  const [matSize, setMatSize] = useState('');
  const [matThumbnail, setMatThumbnail] = useState('');
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Clean canonical live URL based on user's first uploaded file/item
  const firstMaterial = materials.length > 0 ? materials[0] : null;
  const activeItemQuery = getItemQueryParam(firstMaterial);
  const livePageUrl = `https://${subdomain}.unool.co/${internalSlug && internalSlug !== 'showcase' ? internalSlug : (activeItemQuery ? `?${activeItemQuery}` : '')}`;

  // Load published platform posts from Meta Graph API & UNOOL records
  const loadInstagramPosts = async () => {
    if (!workspaceId) return;
    setLoadingPosts(true);
    try {
      const res = await fetch(`${postsApiPath}?workspaceId=${workspaceId}`);
      if (res.ok) {
        const data = await res.json();
        setIsInstagramConnected(!!data.connected);
        setInstagramUsername(data.username || '');
        if (Array.isArray(data.posts)) {
          setPublishedPosts(data.posts);
        }
      }
    } catch (err) {
      console.error(`Failed to load ${platformLabel} posts:`, err);
    } finally {
      setLoadingPosts(false);
    }
  };

  // Fetch page data on mount
  useEffect(() => {
    if (!workspaceId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function loadData() {
      setLoading(true);
      try {
        const res = await fetch(`/api/brand-materials?workspaceId=${workspaceId}`);
        if (res.ok) {
          const data = await res.json();
          if (!cancelled) {
            setSubdomain(data.subdomain || 'user');
            if (data.liveTemplate) {
              setLiveTemplateName(data.liveTemplate);
            }
            if (data.pages) {
              setPages(data.pages);
            }
            if (data.page) {
              setActivePageSlug(data.page.slug || 'showcase');
              setInternalSlug(data.page.slug || 'showcase');
              setTitle(data.page.title || '');
              setTagline(data.page.tagline || '');
              setDescription(data.page.description || '');
              setSelectedTemplate(data.page.theme?.template || 'auto');
              const savedFunnel = data.page.theme?.funnel;
              setFunnel(
                savedFunnel && typeof savedFunnel === 'object'
                  ? { ...DEFAULT_FUNNEL_STATE, ...savedFunnel }
                  : DEFAULT_FUNNEL_STATE
              );
              const sanitized = (data.page.materials || []).map((m: any) => ({
                ...m,
                url: maskCloudflareUrl(m.url),
                thumbnailUrl: m.thumbnailUrl ? maskCloudflareUrl(m.thumbnailUrl) : undefined,
              }));
              setMaterials(sanitized);

              // Initialize linked platform post IDs
              const rawLinked = data.page.linked_posts || data.page.theme?.linked_posts || [];
              const parsedIds = Array.isArray(rawLinked)
                ? rawLinked.map((item: any) => (typeof item === 'string' ? item : (item.id || item.media_id)))
                : [];
              setLinkedPostIds(parsedIds);
            }
          }
        }
      } catch (err) {
        console.error('Failed to load brand materials page:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadData();
    loadInstagramPosts();
    return () => { cancelled = true; };
  }, [workspaceId, platform]);

  // Read URL search params for quick entry from post composer
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('newPostPage') === 'true') {
        const postTitle = sp.get('postTitle') || '';
        startNewPostPage(postTitle);
      }
    }
  }, []);

  // Select an existing page to edit
  const selectPage = (p: BrandMaterialsPageData) => {
    setIsCreatingNewPage(false);
    setActivePageSlug(p.slug || 'showcase');
    setInternalSlug(p.slug || 'showcase');
    setTitle(p.title || '');
    setTagline(p.tagline || '');
    setDescription(p.description || '');
    setSelectedTemplate(p.theme?.template || 'auto');
    const savedFunnel = p.theme?.funnel;
    setFunnel(
      savedFunnel && typeof savedFunnel === 'object'
        ? { ...DEFAULT_FUNNEL_STATE, ...savedFunnel }
        : DEFAULT_FUNNEL_STATE
    );
    const sanitized = (p.materials || []).map((m: any) => ({
      ...m,
      url: maskCloudflareUrl(m.url),
      thumbnailUrl: m.thumbnailUrl ? maskCloudflareUrl(m.thumbnailUrl) : undefined,
    }));
    setMaterials(sanitized);
    const rawLinked = p.linked_posts || p.theme?.linked_posts || [];
    const parsedIds = Array.isArray(rawLinked)
      ? rawLinked.map((item: any) => (typeof item === 'string' ? item : (item.id || item.media_id)))
      : [];
    setLinkedPostIds(parsedIds);
    setSuccessBanner(null);
    setSaveError(null);
  };

  // Start drafting a new brand page for a new post
  const startNewPostPage = (initialTitle?: string) => {
    setIsCreatingNewPage(true);
    const cleanSlug = initialTitle
      ? initialTitle.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 30)
      : `post-${Date.now().toString(36)}`;
    const newSlug = cleanSlug || `post-${Date.now().toString(36)}`;
    setActivePageSlug(newSlug);
    setInternalSlug(newSlug);
    setTitle(initialTitle || '');
    setTagline('');
    setDescription('');
    setSelectedTemplate('auto');
    setFunnel(DEFAULT_FUNNEL_STATE);
    setMaterials([]);
    setLinkedPostIds([]);
    setSuccessBanner(null);
    setSaveError(null);
    setAddBoxOpen(false);
  };

  // Toggle connection for an Instagram post
  const togglePostLink = (postId: string) => {
    setLinkedPostIds(prev =>
      prev.includes(postId) ? prev.filter(id => id !== postId) : [...prev, postId]
    );
  };

  // Link or unlink all published Instagram posts
  const handleLinkAllPosts = () => {
    if (publishedPosts.length === 0) return;
    const allIds = publishedPosts.map(p => p.id);
    const areAllLinked = allIds.every(id => linkedPostIds.includes(id));
    if (areAllLinked) {
      setLinkedPostIds([]);
    } else {
      const combined = Array.from(new Set([...linkedPostIds, ...allIds]));
      setLinkedPostIds(combined);
    }
  };

  // Manually link a platform post via URL or Post/Media ID
  const handleAddManualPost = () => {
    const trimmed = manualPostUrl.trim();
    if (!trimmed) return;
    let identifier = trimmed;
    if (isFacebook) {
      const fbPostMatch = trimmed.match(/\/posts\/([a-zA-Z0-9_-]+)/);
      const fbFbidMatch = trimmed.match(/[?&]story_fbid=([a-zA-Z0-9_-]+)/);
      if (fbPostMatch?.[1]) identifier = fbPostMatch[1];
      else if (fbFbidMatch?.[1]) identifier = fbFbidMatch[1];
    } else {
      const urlMatch = trimmed.match(/\/p\/([a-zA-Z0-9_-]+)/);
      if (urlMatch && urlMatch[1]) {
        identifier = urlMatch[1];
      }
    }
    if (!linkedPostIds.includes(identifier)) {
      setLinkedPostIds(prev => [identifier, ...prev]);
      if (!publishedPosts.some(p => p.id === identifier)) {
        setPublishedPosts(prev => [
          {
            id: identifier,
            caption: trimmed.startsWith('http') ? `Direct Link: ${trimmed}` : `Post ID: ${identifier}`,
            permalink: trimmed.startsWith('http')
              ? trimmed
              : isFacebook
              ? `https://www.facebook.com/${identifier}`
              : `https://www.instagram.com/p/${identifier}/`,
            timestamp: new Date().toISOString(),
            media_type: isFacebook ? 'POST' : 'IMAGE',
          },
          ...prev,
        ]);
      }
    }
    setManualPostUrl('');
  };

  const resolveTargetSlug = (): string => {
    if (isCreatingNewPage) {
      const fromTitle = title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 30);
      return fromTitle || internalSlug || activePageSlug || `post-${Date.now().toString(36)}`;
    }
    return internalSlug || activePageSlug || 'showcase';
  };

  const resetMaterialDraftForm = () => {
    setMatTitle('');
    setMatUrl('');
    setMatDesc('');
    setMatContent('');
    setMatCategory('');
    setMatSize('');
    setMatThumbnail('');
    setAddBoxOpen(false);
  };

  const buildMaterialItemFromDraft = (effectiveTitle: string): MaterialItem => {
    const cleanUrl = maskCloudflareUrl(matUrl.trim());
    const rawThumb = matThumbnail.trim()
      ? maskCloudflareUrl(matThumbnail.trim())
      : matType === 'image' && !cleanUrl.startsWith('data:')
      ? cleanUrl
      : undefined;
    const cleanThumb =
      rawThumb && cleanUrl && rawThumb === cleanUrl && cleanUrl.startsWith('data:') ? undefined : rawThumb;

    return {
      id: `mat-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      type: matType,
      title: effectiveTitle,
      url: cleanUrl || undefined,
      content: matType === 'text' ? matContent.trim() : undefined,
      description: matDesc.trim() || undefined,
      category: matCategory.trim() || undefined,
      size:
        matSize.trim() ||
        (matType === 'text' ? `${matContent.trim().split(/\s+/).filter(Boolean).length} words` : undefined),
      thumbnailUrl: cleanThumb,
      order: materials.length,
    };
  };

  // Auto-commit an uploaded/drafted item in the open Add Material form if user clicked Save directly
  const commitPendingMaterialIfReady = (): MaterialItem[] => {
    if (!addBoxOpen) return materials;
    if (matType === 'text') {
      if (!matContent.trim()) return materials;
    } else if (!matUrl.trim()) {
      return materials;
    }

    const effectiveTitle =
      matTitle.trim() ||
      (matType === 'text' ? deriveTitleFromText(matContent.trim()) : `Brand ${matType.toUpperCase()}`);
    const newItem = buildMaterialItemFromDraft(effectiveTitle);
    const nextMaterials = [newItem, ...materials];
    setMaterials(nextMaterials);
    resetMaterialDraftForm();
    return nextMaterials;
  };

  const persistBrandPage = async (mode: 'connections' | 'full') => {
    if (!workspaceId) {
      const msg = 'Workspace not loaded yet. Please refresh and try again.';
      setSaveError({ message: msg });
      alert(msg);
      return;
    }

    const materialsToSave = commitPendingMaterialIfReady();
    const slugToUse = resolveTargetSlug();

    setSaveError(null);
    if (mode === 'connections') {
      setSavingPostLinks(true);
    } else {
      setSaving(true);
      setSuccessBanner(null);
    }

    try {
      const res = await fetch('/api/brand-materials', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          platform,
          slug: slugToUse,
          title: title.trim() || 'Brand Materials',
          tagline: tagline.trim(),
          description: description.trim(),
          materials: materialsToSave,
          linked_posts: linkedPostIds,
          theme: {
            ...(selectedTemplate && selectedTemplate !== 'auto' ? { template: selectedTemplate } : {}),
            linked_posts: linkedPostIds,
            funnel,
          },
          updateAutomationLink: true,
        }),
      });

      const data = await res.json().catch(() => null);

      if (res.ok) {
        setIsCreatingNewPage(false);
        if (data?.slug) {
          setInternalSlug(data.slug);
          setActivePageSlug(data.slug);
        }
        if (data?.pages) {
          setPages(data.pages);
        }
        const publishedUrl = data?.pageUrl || livePageUrl;
        if (onLinkCreated) {
          onLinkCreated(publishedUrl);
        }

        if (mode === 'connections') {
          setPostLinkSavedToast(`✓ Saved: ${linkedPostIds.length} ${platformLabel} post(s) linked to this page!`);
          setTimeout(() => setPostLinkSavedToast(null), 3500);
        } else {
          setSuccessBanner(publishedUrl);
          try {
            if (typeof window !== 'undefined') {
              window.open(publishedUrl, '_blank');
            }
          } catch {
            // If popup is blocked by browser, user clicks View Created Page
          }
        }
      } else {
        const fallbackMsg =
          res.status === 413
            ? 'Uploaded media is too large to save in one request. Please use a smaller image (under 1.5 MB) or paste an image URL.'
            : mode === 'connections'
            ? `Failed to save ${platformLabel} post connections.`
            : 'Failed to save brand materials page.';
        const serverMsg = data?.error || fallbackMsg;
        setSaveError({ message: serverMsg, code: data?.code });
        alert(serverMsg);
      }
    } catch (err) {
      console.error('Error saving brand materials:', err);
      const errMsg =
        mode === 'connections'
          ? `Error saving ${platformLabel} post connections.`
          : 'An error occurred while saving.';
      setSaveError({ message: errMsg });
      alert(errMsg);
    } finally {
      if (mode === 'connections') {
        setSavingPostLinks(false);
      } else {
        setSaving(false);
      }
    }
  };

  // Save linked post connections instantly
  const handleSavePostLinksOnly = async () => {
    await persistBrandPage('connections');
  };

  // Delete a brand page
  const handleDeletePage = async (slugToDelete: string) => {
    if (!confirm('Are you sure you want to delete this brand page? This action cannot be undone.')) return;
    try {
      const res = await fetch(`/api/brand-materials?workspaceId=${workspaceId}&slug=${slugToDelete}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = await res.json();
        const remaining = data.pages || pages.filter(p => p.slug !== slugToDelete);
        setPages(remaining);
        if (activePageSlug === slugToDelete) {
          if (remaining.length > 0) {
            selectPage(remaining[0]);
          } else {
            startNewPostPage();
          }
        }
      } else {
        alert('Failed to delete page.');
      }
    } catch (err) {
      console.error('Delete page error:', err);
      alert('Error deleting page.');
    }
  };

  // Copy link
  const copyLink = (urlToCopy?: string | React.MouseEvent<HTMLButtonElement>) => {
    const targetUrl = typeof urlToCopy === 'string' ? urlToCopy : livePageUrl;
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    }
  };

  // Copy specific asset link
  const copyAssetLink = (item: MaterialItem) => {
    const itemParam = getItemQueryParam(item);
    const itemUrl = `https://${subdomain}.unool.co/?${itemParam}`;
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(itemUrl);
      setCopiedItemId(item.id);
      setTimeout(() => setCopiedItemId(null), 2000);
    }
  };

  // Process dropped or selected file
  const processUploadedFile = async (file: File) => {
    if (!file) return;

    setUploading(true);
    setSaveError(null);
    try {
      // If it's a plain text file, we can also extract its text
      if (file.type.startsWith('text/') || file.name.endsWith('.md') || file.name.endsWith('.txt')) {
        const text = await file.text();
        setMatContent(text);
        if (!matTitle) setMatTitle(file.name.replace(/\.[^/.]+$/, ''));
        setMatType('text');
        setAddBoxOpen(true);
        setUploading(false);
        return;
      }

      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/brand-materials/upload', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json().catch(() => null);

      if (res.ok && data?.url) {
        const cleanUrl = maskCloudflareUrl(data.url);
        setMatUrl(cleanUrl);
        if (!matTitle) {
          setMatTitle(file.name.replace(/\.[^/.]+$/, ''));
        }
        setMatSize(data.size || '');
        if (data.type === 'image') {
          setMatThumbnail(cleanUrl.startsWith('data:') ? '' : cleanUrl);
          setMatType('image');
        } else if (data.type === 'pdf') {
          setMatType('pdf');
        } else {
          setMatType('doc');
        }
        setAddBoxOpen(true);
      } else {
        const uploadErr = data?.error || 'File upload failed. You can also paste an asset link.';
        setSaveError({ message: uploadErr });
        alert(uploadErr);
      }
    } catch (err) {
      console.error('Upload error:', err);
      const errMsg = 'Error uploading file.';
      setSaveError({ message: errMsg });
      alert(errMsg);
    } finally {
      setUploading(false);
    }
  };

  // File input change
  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processUploadedFile(file);
  };

  // Drag and drop handlers for spacious dropzone
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      processUploadedFile(files[0]);
    }
  };

  // Helper to intelligently derive a title from pasted plain text
  const deriveTitleFromText = (rawText: string) => {
    const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length > 0) {
      const firstLine = lines[0].replace(/^[#*\-•\d.]+\s*/, '');
      return firstLine.length > 50 ? firstLine.slice(0, 47) + '...' : firstLine;
    }
    return 'Brand Story & Notes';
  };

  // Direct paste handler (Ctrl+V) for text or screenshots
  const handleContainerPaste = async (e: React.ClipboardEvent) => {
    const targetTag = (e.target as HTMLElement)?.tagName?.toLowerCase();
    if (targetTag === 'input' || targetTag === 'textarea') {
      return;
    }

    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      setAddBoxOpen(true);
      await processUploadedFile(files[0]);
      setPasteNotice('✓ Screenshot / image uploaded from clipboard!');
      setTimeout(() => setPasteNotice(null), 3500);
      return;
    }

    const text = e.clipboardData?.getData('text');
    if (text && text.trim()) {
      e.preventDefault();
      setMatType('text');
      setMatContent(text);
      if (!matTitle) {
        setMatTitle(deriveTitleFromText(text));
      }
      setAddBoxOpen(true);
      const words = text.trim().split(/\s+/).filter(Boolean).length;
      setPasteNotice(`✓ Pasted ${words} words directly! Review or edit below.`);
      setTimeout(() => setPasteNotice(null), 3500);
    }
  };

  // Quick action: switch directly to text note / write mode
  const handleOpenTextMode = () => {
    setMatType('text');
    setAddBoxOpen(true);
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 80);
  };

  // Insert formatting markup into textarea
  const insertFormatting = (prefix: string, suffix: string = '') => {
    if (!textareaRef.current) {
      setMatContent(prev => prev + prefix + suffix);
      return;
    }
    const el = textareaRef.current;
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const selected = matContent.substring(start, end);
    const replacement = prefix + selected + suffix;
    const newContent = matContent.substring(0, start) + replacement + matContent.substring(end);
    setMatContent(newContent);
    setTimeout(() => {
      el.focus();
      const newCursor = start + prefix.length + selected.length;
      el.setSelectionRange(newCursor, newCursor);
    }, 0);
  };

  // Direct one-click paste from clipboard inside text mode
  const handlePasteFromClipboard = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          setMatContent(text);
          if (!matTitle) {
            setMatTitle(deriveTitleFromText(text));
          }
          const words = text.trim().split(/\s+/).filter(Boolean).length;
          setPasteNotice(`✓ Pasted ${words} words from clipboard!`);
          setTimeout(() => setPasteNotice(null), 3500);
        } else {
          alert('Clipboard is empty or does not contain plain text.');
        }
      } else {
        alert('Please press Ctrl+V directly into the text area below.');
      }
    } catch {
      alert('Could not read clipboard automatically. Please press Ctrl+V inside the text box.');
    }
  };

  // Copy item text content back to clipboard
  const copyItemContent = (item: MaterialItem) => {
    const textToCopy = item.content || item.description || '';
    if (!textToCopy) return;
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(textToCopy);
      setCopiedContentId(item.id);
      setTimeout(() => setCopiedContentId(null), 2000);
    }
  };

  // Add material item to local state
  const handleAddMaterial = () => {
    brandMaterialsHint.complete();
    let effectiveTitle = matTitle.trim();
    if (!effectiveTitle) {
      if (matType === 'text' && matContent.trim()) {
        effectiveTitle = deriveTitleFromText(matContent.trim());
      } else {
        alert('Please provide a title for this material.');
        return;
      }
    }

    if (matType === 'text') {
      if (!matContent.trim()) {
        alert('Please enter or type text content for this material.');
        return;
      }
    } else {
      if (!matUrl.trim()) {
        alert('Please upload a file or provide a destination link.');
        return;
      }
    }

    const newItem = buildMaterialItemFromDraft(effectiveTitle);

    setMaterials([newItem, ...materials]);

    // Reset form
    resetMaterialDraftForm();
  };

  // Delete material
  const handleDeleteMaterial = (id: string) => {
    setMaterials(materials.filter(m => m.id !== id));
  };

  // Save all & publish page
  const handleSavePage = async () => {
    brandMaterialsHint.complete();
    await persistBrandPage('full');
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 300, gap: 12 }}>
        <Loader2 className="animate-spin" size={24} style={{ color: '#C4A265' }} />
        <span style={{ color: '#8B7355', fontSize: 14 }}>Loading Brand &amp; Product Hub...</span>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* ── Success Celebration Banner ── */}
      {successBanner && (
        <div style={{
          background: 'linear-gradient(135deg, #ECFDF5 0%, #F0FDF4 100%)',
          border: '1.5px solid #A7F3D0',
          borderRadius: 18,
          padding: '22px 26px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
          boxShadow: '0 6px 20px rgba(16,185,129,0.12)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#10B981', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <span className="w-5 h-5 bg-white/30 rounded-full" style={{ width: 14, height: 14 }} />
            </div>
            <div>
              <div style={{ color: '#065F46', fontWeight: 800, fontSize: 16 }}>
                Page Created &amp; Live!
              </div>
              <div style={{ color: '#047857', fontSize: 13, marginTop: 3 }}>
                Your dedicated page for this post is now active at:{' '}
                <a href={successBanner} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700, textDecoration: 'underline' }}>
                  {successBanner}
                </a>
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button onClick={() => copyLink(successBanner)} className="un-btn" style={{ fontSize: 13, background: '#FFFFFF' }}>
              {copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
              <span>{copied ? 'Copied' : 'Copy Page Link'}</span>
            </button>
            <a
              href={successBanner}
              target="_blank"
              rel="noopener noreferrer"
              className="un-btn un-btn-primary"
              style={{ fontSize: 13, background: '#059669', borderColor: '#059669', padding: '8px 18px', fontWeight: 700 }}
            >
              <span>View Created Page</span>
              <ExternalLink size={14} />
            </a>
            <button
              type="button"
              onClick={() => startNewPostPage()}
              className="un-btn"
              style={{ fontSize: 13, background: '#F0FDF4', borderColor: '#A7F3D0', color: '#065F46' }}
            >
              <Plus size={14} />
              <span>Create Another Post Page</span>
            </button>
          </div>
        </div>
      )}

      {/* ── Page Switcher & New Post Page Creator Bar ── */}
      <div style={{
        background: '#FFFDF9',
        border: '1.5px solid #E8E0D4',
        borderRadius: 18,
        padding: '14px 20px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 12
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#8B7355', fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            <Layers size={14} style={{ color: '#DF5B4C' }} />
            <span>Brand &amp; Post Pages:</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {pages.map((p, idx) => {
              const isSelected = (!isCreatingNewPage && (internalSlug === p.slug || activePageSlug === p.slug));
              return (
                <button
                  key={p.slug || idx}
                  type="button"
                  onClick={() => selectPage(p)}
                  className="un-btn"
                  style={{
                    padding: '5px 12px',
                    fontSize: 12,
                    borderRadius: 20,
                    background: isSelected ? '#3D2B1F' : '#FFFFFF',
                    color: isSelected ? '#FFFFFF' : '#3D2B1F',
                    borderColor: isSelected ? '#3D2B1F' : '#E8E0D4',
                    fontWeight: 600,
                  }}
                >
                  <span>{p.title || p.slug || 'Showcase'}</span>
                  <span style={{ fontSize: 10.5, opacity: 0.75 }}>({p.materials?.length || 0})</span>
                </button>
              );
            })}

            {isCreatingNewPage && (
              <span style={{
                padding: '5px 12px',
                fontSize: 12,
                borderRadius: 20,
                background: '#ECFDF5',
                color: '#065F46',
                border: '1.5px dashed #10B981',
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5
              }}>
                <Package size={12} />
                <span>New Post Page (Draft)</span>
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => startNewPostPage()}
          className="un-btn un-btn-primary"
          style={{ fontSize: 12, padding: '7px 16px', background: '#DF5B4C', borderColor: '#DF5B4C', borderRadius: 20 }}
          title="Create a dedicated materials page for a new post"
        >
          <Plus size={14} />
          <span>+ Create Page for New Post</span>
        </button>
      </div>

      {/* ── Live Link Banner Card ── */}
      <div style={{
        background: 'linear-gradient(135deg, #FFFDF9 0%, #FDFBF7 100%)',
        border: '1.5px solid #E8E0D4',
        borderRadius: 20,
        padding: '24px 28px',
        boxShadow: '0 4px 20px rgba(61,43,31,0.05)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 20,
        flexWrap: 'wrap'
      }}>
        <div style={{ flex: 1, minWidth: 280 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#DF5B4C', background: '#FDF2F0', padding: '3px 10px', borderRadius: 8 }}>
              Brand &amp; Product Showcase
            </span>
            <span style={{ fontSize: 12, color: '#8B7355', fontWeight: 500 }}>Auto-Dispatched on {platformLabel} DM &amp; Comments</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
            <h2 className="un-editorial-font" style={{ fontSize: 21, fontWeight: 700, color: '#3D2B1F', margin: 0, wordBreak: 'break-all' }}>
              {livePageUrl}
            </h2>
          </div>
          <p style={{ fontSize: 13, color: '#8B7355', margin: '4px 0 0' }}>
            When audience members comment or DM requesting materials, lookbooks, or product info, this dedicated page is shared directly with them.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button onClick={() => copyLink(livePageUrl)} className="un-btn" style={{ fontSize: 13 }}>
            {copied ? <Check size={15} style={{ color: '#10B981' }} /> : <Copy size={15} />}
            <span>{copied ? 'Copied' : 'Copy URL'}</span>
          </button>
          <a href={livePageUrl} target="_blank" rel="noopener noreferrer" className="un-btn un-btn-primary" style={{ fontSize: 13 }}>
            <span>Open Page</span>
            <ExternalLink size={15} />
          </a>
        </div>
      </div>

      {/* ── Brand & Showcase Details (Full-width, zero dead space) ── */}
      <div className="un-card">
        <div className="un-card-header">
          <div className="un-card-title">
            <div className="un-card-title-icon" style={{ background: '#F5F3FF', color: '#7C3AED' }}>
              <Package size={16} />
            </div>
            <span>Brand &amp; Product Details</span>
          </div>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#8B7355', background: '#F5EFE2', padding: '2px 8px', borderRadius: 6 }}>
            Hero Setup
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
          <div className="un-field" style={{ position: 'relative', marginBottom: 0 }}>
            <FeatureDiscoveryCallout
              visible={!loading && brandMaterialsHint.visible}
              testId="hint-brand-materials"
              icon="layers"
              eyebrow="One Page Per Post"
              message="Bundle links or PDFs here — Unool auto-DMs each post's exact page."
              pointer="bottom-left"
              placement="above-left"
              onDismiss={brandMaterialsHint.dismiss}
            />
            <label className="un-label">Brand / Product Showcase Title</label>
            <input
              type="text"
              className="un-input"
              placeholder="e.g. Aura Skincare &amp; Daily Essentials"
              value={title}
              onChange={e => {
                if (e.target.value.trim()) brandMaterialsHint.complete();
                setTitle(e.target.value);
              }}
            />
          </div>

          <div className="un-field" style={{ marginBottom: 0 }}>
            <label className="un-label">Tagline / Subheading</label>
            <input
              type="text"
              className="un-input"
              placeholder="e.g. Official product lookbook, catalogue, and brand guides"
              value={tagline}
              onChange={e => setTagline(e.target.value)}
            />
          </div>
        </div>

        <div className="un-field" style={{ marginTop: 14, marginBottom: 0 }}>
          <label className="un-label">Brand Story &amp; Product Overview</label>
          <textarea
            className="un-input un-textarea"
            style={{ minHeight: 90 }}
            placeholder="Share context about your brand, mission, product line, and what materials are provided in this hub."
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>

        {/* ── Template & Style Preset (From Templates & Design Section) ── */}
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #E8E0D4' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Palette size={15} style={{ color: '#7C3AED' }} />
              <label className="un-label" style={{ marginBottom: 0, fontWeight: 700, fontSize: 13, color: '#3D2B1F' }}>
                Showcase Template &amp; Design Style
              </label>
            </div>
            <span style={{ fontSize: 11.5, color: '#8B7355' }}>
              Profile Live Theme: <strong>{liveTemplateName || 'The Voice'}</strong>
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, alignItems: 'center' }}>
            <UnoolSelect
              value={selectedTemplate}
              onValueChange={setSelectedTemplate}
              aria-label="Brand materials template style"
              searchPlaceholder="Filter templates…"
              size="md"
              options={[
                { value: 'auto', label: `Auto (Matches Live Profile — ${liveTemplateName || 'The Voice'})` },
                { value: 'the-voice', label: 'The Voice', description: 'Editorial & Storyteller', group: 'Influencer' },
                { value: 'the-aesthete', label: 'The Aesthete', description: 'Luxury Curated Magazine', group: 'Influencer' },
                { value: 'the-creator', label: 'The Creator', description: 'Vibrant Motion & Video', group: 'Influencer' },
                { value: 'lover', label: 'The Lover', description: 'Romantic, Emotional & Journal', group: 'Individual' },
                { value: 'lone', label: 'The Lone', description: 'Quiet Cinematic Solitude', group: 'Individual' },
                { value: 'energy', label: 'The Energy', description: 'Discipline & High Voltage', group: 'Individual' },
                { value: 'rebellion', label: 'The Rebellion', description: 'Disruptive Crimson', group: 'Startup' },
                { value: 'vision', label: 'The Vision', description: 'Cyber Blue Intelligence', group: 'Startup' },
                { value: 'human', label: 'The Human', description: 'Warm Organic Terracotta', group: 'Startup' },
                { value: 'the-studio', label: 'The Studio', description: 'High-End Design Editorial', group: 'Agency' },
                { value: 'the-machine', label: 'The Machine', description: 'Data-Driven Performance', group: 'Agency' },
                { value: 'the-club', label: 'The Club', description: 'Culture & Creator Lounge', group: 'Agency' },
                { value: 'the-builder', label: 'The Builder', description: 'Productivity Blueprint', group: 'Entrepreneur' },
                { value: 'the-visionary', label: 'The Visionary', description: 'Executive Champagne Gold', group: 'Entrepreneur' },
                { value: 'the-hustler', label: 'The Hustler', description: 'High-Speed Hyper Rose', group: 'Entrepreneur' },
              ]}
            />

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <a
                href={`${livePageUrl}${selectedTemplate !== 'auto' ? (livePageUrl.includes('?') ? `&template=${selectedTemplate}` : `?template=${selectedTemplate}`) : ''}`}
                target="_blank"
                rel="noopener noreferrer"
                className="un-btn"
                style={{ fontSize: 12, padding: '8px 14px', background: '#F5F3FF', borderColor: '#DDD6FE', color: '#6D28D9', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                title="Preview this page with the selected template style"
              >
                <Eye size={13} />
                <span>Preview Template Style</span>
                <ExternalLink size={12} />
              </a>
              <span style={{ fontSize: 11, color: '#8B7355' }}>
                All 15 templates share identical section layout
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Materials Asset Manager & Dropzone (Full-width, zero dead space) ── */}
      <div className="un-card">
        <div className="un-card-header">
          <div className="un-card-title">
            <div className="un-card-title-icon" style={{ background: '#ECFDF5', color: '#047857' }}>
              <Database size={16} />
            </div>
            <span>Brand Materials Repository</span>
          </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  onClick={handleOpenTextMode}
                  className="un-btn"
                  style={{ fontSize: 12, padding: '6px 12px', background: '#EFF6FF', borderColor: '#BFDBFE', color: '#1D4ED8' }}
                  title="Type a note or guide directly"
                >
                  <PenTool size={13} />
                  <span>Write Note</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAddBoxOpen(!addBoxOpen)}
                  className="un-btn un-btn-primary"
                  style={{ fontSize: 12, padding: '6px 14px' }}
                >
                  {addBoxOpen ? <ChevronUp size={14} /> : <Plus size={14} />}
                  <span>{addBoxOpen ? 'Close Form' : 'Add Material'}</span>
                </button>
              </div>
            </div>

            <p style={{ fontSize: 13, color: '#8B7355', margin: '0 0 16px' }}>
              Add images, direct text stories, PDFs, guides, and website links for your brand or product.
            </p>

            {/* ── Spacious Drag & Drop Upload Zone + Direct Paste ── */}
            <div
              tabIndex={0}
              onPaste={handleContainerPaste}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              style={{
                minHeight: 170,
                padding: '24px 20px',
                textAlign: 'center',
                background: isDraggingOver ? '#FEF3C7' : '#FAF8F5',
                border: isDraggingOver ? '2px dashed #D97706' : '2px dashed #E5DFD5',
                borderRadius: 16,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                transition: 'all 0.2s ease',
                marginBottom: 16,
                outline: 'none',
              }}
            >
              <input
                type="file"
                ref={fileInputRef}
                style={{ display: 'none' }}
                accept="image/*,application/pdf,text/*,.doc,.docx"
                onChange={handleFileInputChange}
              />
              <div style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                background: isDraggingOver ? '#FDE68A' : '#F0EBE3',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#8B7355',
                transition: 'transform 0.2s ease',
                transform: isDraggingOver ? 'scale(1.1)' : 'scale(1)',
              }}>
                {uploading ? <Loader2 className="animate-spin" size={22} /> : <Upload size={22} />}
              </div>
              <div>
                <div style={{ color: '#3D2B1F', fontWeight: 700, fontSize: 14 }}>
                  {uploading ? 'Uploading Asset to R2...' : isDraggingOver ? 'Drop files here!' : 'Drop files, write notes directly, or paste text / stories'}
                </div>
                <div style={{ color: '#8B7355', fontSize: 12, marginTop: 4 }}>
                  Type notes directly, write guides, or press <kbd style={{ padding: '2px 6px', background: '#F0EBE3', borderRadius: 4, border: '1px solid #D6CEBE', fontSize: 11, fontFamily: 'monospace', fontWeight: 600 }}>Ctrl+V</kbd> to paste text &amp; screenshots — no files needed!
                </div>
              </div>

              {/* Action buttons inside dropzone */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="un-btn"
                  style={{ fontSize: 12, padding: '7px 14px', background: '#FFFFFF', color: '#3D2B1F' }}
                >
                  <Upload size={14} />
                  <span>Browse Files</span>
                </button>
                <span style={{ fontSize: 12, color: '#A89987', fontWeight: 600 }}>or</span>
                <button
                  type="button"
                  onClick={handleOpenTextMode}
                  className="un-btn"
                  style={{ fontSize: 12, padding: '7px 14px', background: '#EFF6FF', borderColor: '#BFDBFE', color: '#1D4ED8' }}
                >
                  <PenTool size={13} />
                  <span>Write Note Directly</span>
                </button>
              </div>
            </div>

            {/* Notification alert when text or screenshot is pasted */}
            {pasteNotice && (
              <div style={{
                background: '#ECFDF5',
                border: '1px solid #6EE7B7',
                borderRadius: 12,
                padding: '10px 14px',
                marginBottom: 16,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: '#065F46',
                fontSize: 12.5,
                fontWeight: 600,
              }}>
                <span className="w-2 h-2 rounded-full bg-[#10B981] inline-block flex-shrink-0" />
                <span>{pasteNotice}</span>
              </div>
            )}

            {/* ── Expandable Inline Add Material Box (No Popup Dialog) ── */}
            {addBoxOpen && (
              <div style={{
                background: '#FFFDF9',
                border: '1.5px solid #E8E0D4',
                borderRadius: 16,
                padding: '20px',
                marginBottom: 16,
                boxShadow: '0 4px 16px rgba(61,43,31,0.06)',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: '#3D2B1F' }}>
                    Add New Showcase Material
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddBoxOpen(false)}
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#8B7355' }}
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Type selector */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                  {[
                    { id: 'image', label: 'Image', icon: <ImageIcon size={14} /> },
                    { id: 'text', label: 'Write Note', icon: <PenTool size={14} /> },
                    { id: 'pdf', label: 'PDF', icon: <FileText size={14} /> },
                    { id: 'doc', label: 'Doc', icon: <File size={14} /> },
                    { id: 'website', label: 'Link', icon: <Globe size={14} /> },
                  ].map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setMatType(t.id as any)}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 4,
                        padding: '8px 4px',
                        borderRadius: 10,
                        border: matType === t.id ? '2px solid #3D2B1F' : '1px solid #E8E0D4',
                        background: matType === t.id ? '#FAF7F2' : '#FFFDF9',
                        color: matType === t.id ? '#3D2B1F' : '#8B7355',
                        fontWeight: 600,
                        fontSize: 11.5,
                        cursor: 'pointer'
                      }}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>

                {/* Dynamic Form Fields */}
                {matType === 'text' ? (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Title / Heading *</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="e.g. Care Instructions, Brand Story, or Size Guide"
                          value={matTitle}
                          onChange={e => setMatTitle(e.target.value)}
                        />
                      </div>

                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Category</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="e.g. Guide, Story, FAQ"
                          value={matCategory}
                          onChange={e => setMatCategory(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                        <label className="un-label" style={{ marginBottom: 0 }}>
                          Note Content / Story / Guide *
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            onClick={() => insertFormatting('# ')}
                            className="un-btn"
                            style={{ padding: '2px 8px', fontSize: 11, background: '#FAF7F2', fontWeight: 700 }}
                            title="Insert Heading"
                          >
                            H1
                          </button>
                          <button
                            type="button"
                            onClick={() => insertFormatting('## ')}
                            className="un-btn"
                            style={{ padding: '2px 8px', fontSize: 11, background: '#FAF7F2', fontWeight: 700 }}
                            title="Insert Subheading"
                          >
                            H2
                          </button>
                          <button
                            type="button"
                            onClick={() => insertFormatting('• ')}
                            className="un-btn"
                            style={{ padding: '2px 8px', fontSize: 11, background: '#FAF7F2' }}
                            title="Insert Bullet Point"
                          >
                            • Bullet
                          </button>
                          <button
                            type="button"
                            onClick={() => insertFormatting('**', '**')}
                            className="un-btn"
                            style={{ padding: '2px 8px', fontSize: 11, background: '#FAF7F2', fontWeight: 700 }}
                            title="Bold Text"
                          >
                            B
                          </button>
                          <button
                            type="button"
                            onClick={handlePasteFromClipboard}
                            className="un-btn"
                            style={{ padding: '2px 9px', fontSize: 11, background: '#EFF6FF', borderColor: '#BFDBFE', color: '#1D4ED8' }}
                            title="Paste from clipboard"
                          >
                            <ClipboardPaste size={12} />
                            <span>Paste</span>
                          </button>
                          {matContent && (
                            <button
                              type="button"
                              onClick={() => setMatContent('')}
                              style={{ background: 'transparent', border: 'none', color: '#8B7355', fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      </div>
                      <textarea
                        ref={textareaRef}
                        className="un-input un-textarea"
                        style={{ minHeight: 150, fontFamily: 'inherit', lineHeight: 1.6 }}
                        placeholder="Type your notes, product details, craft guide, FAQ, or brand story directly here...&#10;&#10;Supports headings (#), bullet lists (- or •), bold (**text**), or simple paragraphs."
                        value={matContent}
                        onChange={e => setMatContent(e.target.value)}
                        onBlur={() => {
                          if (!matTitle.trim() && matContent.trim()) {
                            setMatTitle(deriveTitleFromText(matContent));
                          }
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, fontSize: 11, color: '#8B7355' }}>
                        <span>
                          {matContent.trim() ? (
                            <>
                              <strong>{matContent.trim().split(/\s+/).filter(Boolean).length}</strong> words • <strong>{matContent.length}</strong> chars • <strong>{matContent.split('\n').length}</strong> lines
                            </>
                          ) : (
                            'Type directly or paste from clipboard — no .txt or .md files needed'
                          )}
                        </span>
                        <span>Markdown &amp; plain text supported</span>
                      </div>
                    </div>

                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label className="un-label">Brief Description</label>
                      <input
                        type="text"
                        className="un-input"
                        placeholder="Short summary for viewers"
                        value={matDesc}
                        onChange={e => setMatDesc(e.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Title / Heading *</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="e.g. Care Instructions, Brand Story, or Size Guide"
                          value={matTitle}
                          onChange={e => setMatTitle(e.target.value)}
                        />
                      </div>

                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Asset URL or Uploaded Link *</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="https://... (or use the dropzone above)"
                          value={matUrl}
                          onChange={e => setMatUrl(maskCloudflareUrl(e.target.value))}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Brief Description</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="Short summary for viewers"
                          value={matDesc}
                          onChange={e => setMatDesc(e.target.value)}
                        />
                      </div>

                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Category</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="e.g. Toys, Lookbook"
                          value={matCategory}
                          onChange={e => setMatCategory(e.target.value)}
                        />
                      </div>

                      <div className="un-field" style={{ marginBottom: 0 }}>
                        <label className="un-label">Size / Format</label>
                        <input
                          type="text"
                          className="un-input"
                          placeholder="e.g. 20 KB"
                          value={matSize}
                          onChange={e => setMatSize(e.target.value)}
                        />
                      </div>
                    </div>
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => setAddBoxOpen(false)}
                    className="un-btn"
                    style={{ fontSize: 12 }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleAddMaterial}
                    className="un-btn un-btn-primary"
                    style={{ fontSize: 12 }}
                  >
                    <Plus size={14} />
                    <span>Add to Showcase</span>
                  </button>
                </div>
              </div>
            )}

            {/* ── Materials List ── */}
            {materials.length === 0 ? (
              <div style={{
                padding: '24px',
                textAlign: 'center',
                background: '#FAF8F5',
                border: '1px solid #E5DFD5',
                borderRadius: 14,
                color: '#8B7355',
                fontSize: 13,
              }}>
                No materials placed yet. Drag files into the box above or click "+ Add Material".
              </div>
            ) : (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
                gap: 12,
              }}>
                {materials.map((item, idx) => (
                  <div
                    key={item.id || idx}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '12px 14px',
                      background: '#FFFDF9',
                      border: '1px solid #E8E0D4',
                      borderRadius: 12,
                      boxShadow: '0 1px 3px rgba(61,43,31,0.03)'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, overflow: 'hidden' }}>
                      <div style={{
                        width: 40,
                        height: 40,
                        borderRadius: 10,
                        background: item.type === 'image' ? '#ECFDF5' : item.type === 'text' ? '#EFF6FF' : item.type === 'pdf' ? '#FFF1F2' : item.type === 'doc' ? '#FEF3C7' : '#F5F3FF',
                        color: item.type === 'image' ? '#047857' : item.type === 'text' ? '#1D4ED8' : item.type === 'pdf' ? '#BE123C' : item.type === 'doc' ? '#B45309' : '#7C3AED',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        overflow: 'hidden'
                      }}>
                        {(item.type === 'image' && (item.thumbnailUrl || item.url)) ? (
                          <img src={item.thumbnailUrl || item.url} alt={item.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : item.type === 'image' ? (
                          <ImageIcon size={18} />
                        ) : item.type === 'text' ? (
                          <AlignLeft size={18} />
                        ) : item.type === 'pdf' ? (
                          <FileText size={18} />
                        ) : item.type === 'doc' ? (
                          <File size={18} />
                        ) : (
                          <Globe size={18} />
                        )}
                      </div>
                      <div style={{ overflow: 'hidden' }}>
                        <div style={{ color: '#3D2B1F', fontWeight: 600, fontSize: 13.5, textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                          {item.title}
                        </div>
                        {item.type === 'text' && (item.content || item.description) && (
                          <div style={{
                            color: '#6B5E51',
                            fontSize: 12,
                            marginTop: 2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}>
                            {item.content || item.description}
                          </div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: '#8B7355', marginTop: 2 }}>
                          <span style={{ textTransform: 'uppercase', fontWeight: 700 }}>{item.type}</span>
                          {item.size && <span>• {item.size}</span>}
                          {item.category && <span>• {item.category}</span>}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {item.type === 'text' && (
                        <button
                          type="button"
                          onClick={() => copyItemContent(item)}
                          className="un-btn"
                          style={{ padding: '5px 8px', fontSize: 11, background: '#EFF6FF', borderColor: '#BFDBFE', color: '#1D4ED8' }}
                          title="Copy pasted text to clipboard"
                        >
                          {copiedContentId === item.id ? <Check size={13} style={{ color: '#10B981' }} /> : <Copy size={13} />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => copyAssetLink(item)}
                        className="un-btn"
                        style={{ padding: '5px 8px', fontSize: 11, background: '#FAF8F5' }}
                        title="Copy direct showcase link for this asset"
                      >
                        {copiedItemId === item.id ? <Check size={13} style={{ color: '#10B981' }} /> : <Share2 size={13} />}
                      </button>
                      {item.url && (
                        <a
                          href={maskCloudflareUrl(item.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="un-btn"
                          style={{ padding: '5px 8px', fontSize: 11, background: '#FAF8F5' }}
                          title="Preview Asset"
                        >
                          <ExternalLink size={13} />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteMaterial(item.id)}
                        className="un-btn"
                        style={{ padding: '5px 8px', fontSize: 11, color: '#DC2626', borderColor: '#FECACA' }}
                        title="Delete Asset"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

      {/* ── Connect to Published Platform Posts ── */}
      <div className="un-card" style={{ border: linkedPostIds.length > 0 ? `1.5px solid ${accentBorder}` : undefined }}>
        <div className="un-card-header" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="un-card-title">
            <div
              className="un-card-title-icon"
              style={{
                background: accentBg,
                color: accentHex,
                border: `1px solid ${accentBorder}`
              }}
            >
              {renderPlatformIcon(17)}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>Connect to Published {platformLabel} Posts</span>
              {isInstagramConnected ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#047857',
                    background: '#ECFDF5',
                    border: '1px solid #A7F3D0',
                    padding: '2.5px 9px',
                    borderRadius: 9999,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} />
                  {isFacebook ? (instagramUsername || 'Facebook Page') : `@${instagramUsername || 'instagram'}`} Connected
                </span>
              ) : (
                <a
                  href="/dashboard/settings"
                  className="un-btn"
                  style={{ fontSize: 11, padding: '3px 8px', color: '#8B7355', textDecoration: 'none' }}
                >
                  Connect {platformLabel}
                </a>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {publishedPosts.length > 0 && (
              <button
                type="button"
                onClick={handleLinkAllPosts}
                className="un-btn"
                style={{ fontSize: 11.5, padding: '5px 12px' }}
                title="Link or unlink all published posts"
              >
                {publishedPosts.length > 0 && publishedPosts.every(p => linkedPostIds.includes(p.id))
                  ? 'Unlink All Posts'
                  : 'Link All Published Posts'}
              </button>
            )}
            <button
              type="button"
              onClick={loadInstagramPosts}
              className="un-btn"
              style={{ padding: '5px 9px', fontSize: 11.5 }}
              title={`Refresh published posts from ${platformLabel}`}
            >
              <RotateCw size={13} className={loadingPosts ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={handleSavePostLinksOnly}
              disabled={savingPostLinks}
              className="un-btn un-btn-primary"
              style={{ fontSize: 11.5, padding: '5px 14px', background: accentHex, borderColor: accentHex }}
            >
              {savingPostLinks ? (
                <>
                  <Loader2 className="animate-spin" size={13} />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Check size={13} />
                  <span>Save Post Connections</span>
                </>
              )}
            </button>
          </div>
        </div>

        <p style={{ fontSize: 13, color: '#8B7355', margin: '0 0 16px', lineHeight: 1.5 }}>
          Link this brand page (<strong>{title || activePageSlug}</strong>) to one, many, or all of your published {platformLabel} posts.
          Whenever audience members comment on these posts, UNOOL&apos;s automation will instantly reply and DM this specific brand page URL (
          <code style={{ fontSize: 11.5, background: '#F5EFE2', padding: '1px 5px', borderRadius: 4, color: '#3D2B1F' }}>
            {livePageUrl}
          </code>
          ) instead of a generic link.
        </p>

        {/* ── Save Error Notice ── */}
        {saveError && (
          <div
            role="alert"
            style={{
              background: '#FEF2F2',
              border: '1.5px solid #FECACA',
              borderRadius: 12,
              padding: '12px 16px',
              fontSize: 13,
              color: '#991B1B',
              marginBottom: 16,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontWeight: 700 }}>{saveError.message}</div>
              {saveError.code === 'PLAN_LIMIT_EXCEEDED' && (
                <div style={{ fontSize: 12, marginTop: 4, color: '#7F1D1D' }}>
                  {pages.length > 0
                    ? 'You can select an existing brand page above to edit or link posts, or upgrade your plan to add more pages.'
                    : 'Upgrade your plan to unlock brand materials pages.'}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {saveError.code === 'PLAN_LIMIT_EXCEEDED' && (
                <a
                  href="/dashboard/billing"
                  className="un-btn un-btn-primary"
                  style={{ fontSize: 12, padding: '5px 12px', textDecoration: 'none' }}
                >
                  Upgrade Plan
                </a>
              )}
              <button
                type="button"
                onClick={() => setSaveError(null)}
                aria-label="Dismiss error"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#991B1B', padding: 4 }}
              >
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        {/* ── Saved Toast Notice ── */}
        {postLinkSavedToast && (
          <div
            style={{
              background: '#ECFDF5',
              border: '1.5px solid #A7F3D0',
              borderRadius: 12,
              padding: '10px 16px',
              fontSize: 13,
              fontWeight: 600,
              color: '#047857',
              marginBottom: 16,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <CheckCircle2 size={16} />
            <span>{postLinkSavedToast}</span>
          </div>
        )}

        {/* ── Search & Manual Post Link Toolbar ── */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 16,
            background: '#FAF8F5',
            padding: '12px 14px',
            borderRadius: 14,
            border: '1px solid #F0EAE1',
          }}
        >
          {/* Caption Search */}
          <div style={{ position: 'relative', flex: '1 1 240px' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 11, color: '#8B7355' }} />
            <input
              type="text"
              placeholder="Search published posts by caption..."
              value={postSearchQuery}
              onChange={e => setPostSearchQuery(e.target.value)}
              className="un-input"
              style={{ paddingLeft: 32, fontSize: 12.5 }}
            />
          </div>

          {/* Manual Post URL or ID input */}
          <div style={{ display: 'flex', gap: 6, flex: '1 1 300px' }}>
            <input
              type="text"
              placeholder={isFacebook ? 'Paste Facebook post URL or Post ID (e.g. facebook.com/.../posts/...)' : 'Paste Instagram post URL or Media ID (e.g. instagram.com/p/...)'}
              value={manualPostUrl}
              onChange={e => setManualPostUrl(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddManualPost();
                }
              }}
              className="un-input"
              style={{ fontSize: 12.5 }}
            />
            <button
              type="button"
              onClick={handleAddManualPost}
              className="un-btn"
              style={{ fontSize: 12, padding: '6px 14px', background: '#FFFFFF', fontWeight: 600, flexShrink: 0 }}
            >
              <Plus size={13} />
              <span>Connect</span>
            </button>
          </div>
        </div>

        {/* ── Posts List / Grid ── */}
        {loadingPosts ? (
          <div
            style={{
              padding: '36px',
              textAlign: 'center',
              background: '#FAF8F5',
              borderRadius: 14,
              color: '#8B7355',
              fontSize: 13,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
            }}
          >
            <Loader2 className="animate-spin" size={18} style={{ color: accentHex }} />
            <span>Loading your published {platformLabel} posts...</span>
          </div>
        ) : publishedPosts.length === 0 ? (
          <div
            style={{
              padding: '28px 24px',
              textAlign: 'center',
              background: '#FAF8F5',
              borderRadius: 14,
              color: '#8B7355',
              fontSize: 13,
              border: '1.5px dashed #E8E0D4',
            }}
          >
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: '50%',
                background: accentBg,
                color: accentHex,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 10px',
              }}
            >
              {renderPlatformIcon(22)}
            </div>
            <div style={{ fontWeight: 700, color: '#3D2B1F', marginBottom: 4 }}>
              {isInstagramConnected ? 'No published posts found yet' : `${platformLabel} account not connected`}
            </div>
            <p style={{ margin: '0 auto 12px', maxWidth: 440, fontSize: 12.5, lineHeight: 1.45 }}>
              {isInstagramConnected
                ? `When you publish posts on ${platformLabel} or via UNOOL Composer, they will automatically appear here. You can also paste any ${platformLabel} post link in the box above to link it directly.`
                : `Connect your ${platformLabel} account in Settings to automatically sync your posts, or paste any ${platformLabel} post URL above to link it immediately.`}
            </p>
            {!isInstagramConnected && (
              <a
                href="/dashboard/settings"
                className="un-btn un-btn-primary"
                style={{ fontSize: 12, padding: '6px 14px', textDecoration: 'none', display: 'inline-flex' }}
              >
                Connect {platformLabel} Account
              </a>
            )}
          </div>
        ) : (
          (() => {
            const filteredPosts = publishedPosts.filter(p => {
              if (!postSearchQuery.trim()) return true;
              const q = postSearchQuery.toLowerCase();
              return (
                (p.caption && p.caption.toLowerCase().includes(q)) ||
                (p.id && p.id.toLowerCase().includes(q)) ||
                (p.permalink && p.permalink.toLowerCase().includes(q))
              );
            });

            return (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                    gap: 12,
                    maxHeight: 460,
                    overflowY: 'auto',
                    paddingRight: 4,
                  }}
                >
                  {filteredPosts.map(post => {
                    const isLinked = linkedPostIds.includes(post.id);
                    return (
                      <div
                        key={post.id}
                        style={{
                          background: isLinked ? (isFacebook ? '#F4F9FF' : '#FFF9FB') : '#FFFFFF',
                          border: isLinked ? `2px solid ${accentHex}` : '1.5px solid #E8E0D4',
                          borderRadius: 14,
                          padding: '12px 14px',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: 10,
                          boxShadow: isLinked ? (isFacebook ? '0 4px 14px rgba(24,119,242,0.12)' : '0 4px 14px rgba(225,48,108,0.12)') : '0 1px 3px rgba(61,43,31,0.02)',
                          transition: 'all 0.2s ease',
                        }}
                      >
                        <div>
                          {/* Post Header Row */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  textTransform: 'uppercase',
                                  letterSpacing: '0.04em',
                                  padding: '2px 7px',
                                  borderRadius: 5,
                                  background: isLinked ? accentBg : '#F5EFE2',
                                  color: isLinked ? accentHex : '#8B7355',
                                }}
                              >
                                {post.media_type || 'POST'}
                              </span>
                              {post.timestamp && (
                                <span style={{ fontSize: 11, color: '#A89F91' }}>
                                  {new Date(post.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                </span>
                              )}
                            </div>

                            {post.permalink && (
                              <a
                                href={post.permalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="un-btn"
                                style={{ padding: '3px 7px', fontSize: 11, background: '#FAF8F5' }}
                                title={`Open post on ${platformLabel}`}
                              >
                                <ExternalLink size={12} />
                              </a>
                            )}
                          </div>

                          {/* Post Thumbnail & Caption */}
                          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                            <div
                              style={{
                                width: 54,
                                height: 54,
                                borderRadius: 8,
                                background: '#F5EFE2',
                                overflow: 'hidden',
                                flexShrink: 0,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                border: '1px solid #E8E0D4',
                              }}
                            >
                              {post.media_url ? (
                                <img
                                  src={post.media_url}
                                  alt="Post preview"
                                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                />
                              ) : (
                                renderPlatformIcon(22, { color: '#C4A265' })
                              )}
                            </div>

                            <div style={{ flex: 1, minWidth: 0 }}>
                              <p
                                style={{
                                  fontSize: 12,
                                  color: '#3D2B1F',
                                  margin: 0,
                                  lineHeight: 1.4,
                                  display: '-webkit-box',
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: 'vertical',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {post.caption || 'No caption for this post.'}
                              </p>
                              <div style={{ fontSize: 10.5, color: '#8B7355', marginTop: 4, fontFamily: 'monospace' }}>
                                ID: {post.id.slice(0, 16)}...
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Connection Toggle Button */}
                        <button
                          type="button"
                          onClick={() => togglePostLink(post.id)}
                          className="un-btn"
                          style={{
                            width: '100%',
                            fontSize: 11.5,
                            padding: '6px 10px',
                            fontWeight: 700,
                            background: isLinked ? accentHex : '#FFFFFF',
                            color: isLinked ? '#FFFFFF' : '#3D2B1F',
                            borderColor: isLinked ? accentHex : '#E8E0D4',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            transition: 'all 0.15s ease',
                          }}
                        >
                          {isLinked ? (
                            <>
                              <Check size={13} />
                              <span>✓ Linked to this Page</span>
                            </>
                          ) : (
                            <>
                              <Plus size={13} />
                              <span>Link to this Page</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Footer connection count summary */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: 14,
                    paddingTop: 12,
                    borderTop: '1px solid #F0EAE1',
                    fontSize: 12,
                    color: '#8B7355',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {renderPlatformIcon(14, { color: accentHex })}
                    <span style={{ fontWeight: 600, color: '#3D2B1F' }}>
                      {linkedPostIds.length} of {publishedPosts.length} post(s) linked to this page.
                    </span>
                  </div>
                  <span>
                    Audience commenting on linked posts will automatically receive this page via {isFacebook ? 'SignalFB' : 'SignalDM'}.
                  </span>
                </div>
              </>
            );
          })()
        )}
      </div>

      {/* ── All Created Brand & Post Pages Gallery ── */}
      <div className="un-card">
        <div className="un-card-header">
          <div className="un-card-title">
            <div className="un-card-title-icon" style={{ background: '#F5EFE2', color: '#8B7355' }}>
              <Layers size={16} />
            </div>
            <span>Your Brand &amp; Post Pages ({pages.length})</span>
          </div>
          <button
            type="button"
            onClick={() => startNewPostPage()}
            className="un-btn un-btn-primary"
            style={{ fontSize: 12, padding: '6px 14px' }}
          >
            <Plus size={14} />
            <span>Create Page for New Post</span>
          </button>
        </div>

        <p style={{ fontSize: 13, color: '#8B7355', margin: '0 0 16px' }}>
          Every post, product drop, or lookbook can have its own dedicated page. Audience members who interact with your {platformLabel} posts will automatically receive the matching link via {isFacebook ? 'SignalFB' : 'SignalDM'}.
        </p>

        {pages.length === 0 ? (
          <div style={{ padding: '24px', textAlign: 'center', background: '#FAF8F5', borderRadius: 14, color: '#8B7355', fontSize: 13 }}>
            No pages created yet. Fill out the details above and click &quot;Save &amp; Create Page&quot;.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: 14 }}>
            {pages.map((p, idx) => {
              const pFirstMat = (p.materials && p.materials.length > 0) ? p.materials[0] : null;
              const pItemQuery = getItemQueryParam(pFirstMat);
              const pUrl = `https://${subdomain}.unool.co/${p.slug !== 'showcase' ? p.slug : (pItemQuery ? `?${pItemQuery}` : '')}`;
              const isCurrent = activePageSlug === p.slug;
              const pLinkedCount = (p.linked_posts && p.linked_posts.length) || (p.theme?.linked_posts && p.theme.linked_posts.length) || 0;

              return (
                <div
                  key={p.id || p.slug || idx}
                  style={{
                    background: isCurrent ? '#FFFDF9' : '#FFFFFF',
                    border: isCurrent ? '2px solid #3D2B1F' : '1.5px solid #E8E0D4',
                    borderRadius: 16,
                    padding: '16px 18px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 12,
                    boxShadow: isCurrent ? '0 4px 16px rgba(61,43,31,0.08)' : '0 1px 4px rgba(61,43,31,0.02)',
                    transition: 'all 0.2s ease',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: isCurrent ? '#DF5B4C' : '#8B7355', background: isCurrent ? '#FDF2F0' : '#F5EFE2', padding: '2px 8px', borderRadius: 6 }}>
                        {p.slug === 'showcase' ? 'Default Showcase' : `/${p.slug}`}
                      </span>
                      {isCurrent && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: '#047857', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <Check size={12} /> Active in Editor
                        </span>
                      )}
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#3D2B1F', marginBottom: 4 }}>
                      {p.title || 'Untitled Page'}
                    </div>
                    {p.tagline && (
                      <div style={{ fontSize: 12, color: '#8B7355', marginBottom: 8, lineHeight: 1.4 }}>
                        {p.tagline}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11, color: '#6B5E51' }}>
                      <span style={{ fontWeight: 600 }}>{p.materials?.length || 0} materials</span>
                      <span>•</span>
                      <a href={pUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#8B7355', textDecoration: 'underline', maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {pUrl}
                      </a>
                    </div>

                    {/* Platform Linked Posts Count Pill */}
                    {pLinkedCount > 0 ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: accentHex, fontWeight: 600, marginTop: 6 }}>
                        {renderPlatformIcon(12)}
                        <span>{pLinkedCount} {platformLabel} post(s) linked</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#A89F91', marginTop: 6 }}>
                        {renderPlatformIcon(12)}
                        <span>Not linked to {platformLabel} yet</span>
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8, borderTop: '1px solid #F0EAE1', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <a
                        href={pUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="un-btn"
                        style={{ padding: '5px 10px', fontSize: 11.5, background: '#FAF8F5' }}
                        title="View live page"
                      >
                        <ExternalLink size={13} />
                        <span>Open</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => copyLink(pUrl)}
                        className="un-btn"
                        style={{ padding: '5px 8px', fontSize: 11.5, background: '#FAF8F5' }}
                        title="Copy page URL"
                      >
                        <Copy size={13} />
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() => selectPage(p)}
                          className="un-btn un-btn-primary"
                          style={{ padding: '5px 12px', fontSize: 11.5 }}
                        >
                          Edit
                        </button>
                      )}
                      {pages.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeletePage(p.slug || '')}
                          className="un-btn"
                          style={{ padding: '5px 8px', fontSize: 11.5, color: '#DC2626', borderColor: '#FECACA' }}
                          title="Delete this page"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── DM Lead Capture & Funnel Superpowers ── */}
      <div style={{
        background: '#FFFDF9',
        border: '1.5px solid #E8E0D4',
        borderRadius: 18,
        padding: '20px 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}>
        <div>
          <div style={{ color: '#3D2B1F', fontWeight: 700, fontSize: 15 }}>
            DM Lead Capture &amp; Funnel Superpowers
          </div>
          <div style={{ color: '#8B7355', fontSize: 12.5, marginTop: 3 }}>
            Priority: Post-Specific Campaign → This Post&apos;s Brand &amp; Materials (auto-DMs once per commenter) → Global All-Posts Campaign.
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#3D2B1F', cursor: 'pointer', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={funnel.capture_email}
              onChange={(e) => setFunnel((prev) => ({ ...prev, capture_email: e.target.checked }))}
            />
            <span>Capture Email in DM</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#3D2B1F', cursor: 'pointer', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={funnel.capture_phone}
              onChange={(e) => setFunnel((prev) => ({ ...prev, capture_phone: e.target.checked }))}
            />
            <span>Capture Phone / WhatsApp</span>
          </label>
          {funnel.capture_email && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#3D2B1F', cursor: 'pointer', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={funnel.send_email_delivery}
                onChange={(e) => setFunnel((prev) => ({ ...prev, send_email_delivery: e.target.checked }))}
              />
              <span>Auto-Send Email Copy</span>
            </label>
          )}
          {!isFacebook && (
            <>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#3D2B1F', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={funnel.require_follow}
                  onChange={(e) => setFunnel((prev) => ({ ...prev, require_follow: e.target.checked }))}
                />
                <span>Follow-to-Unlock Gate</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#3D2B1F', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={funnel.nudge_enabled}
                  onChange={(e) => setFunnel((prev) => ({ ...prev, nudge_enabled: e.target.checked }))}
                />
                <span>3h Unclicked Nudge</span>
              </label>
            </>
          )}
        </div>

        {(funnel.capture_email || funnel.capture_phone) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: '#6E5A48' }}>
              Lead Capture Prompt (sent before delivering this page&apos;s link)
            </label>
            <textarea
              rows={2}
              value={funnel.capture_prompt}
              onChange={(e) => setFunnel((prev) => ({ ...prev, capture_prompt: e.target.value }))}
              placeholder="Drop your best email below and I will send your permanent copy right away 👇"
              style={{
                width: '100%',
                borderRadius: 10,
                border: '1px solid #DDD2C0',
                padding: '10px 12px',
                fontSize: 13,
                color: '#3D2B1F',
                background: '#FFFFFF',
                resize: 'vertical',
              }}
            />
          </div>
        )}
      </div>

      {/* ── Persistent Save Action Bar ── */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '20px 28px',
        background: '#FFFDF9',
        border: '1.5px solid #E8E0D4',
        borderRadius: 18,
        boxShadow: '0 2px 10px rgba(61,43,31,0.04)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 10px #10B981' }} />
          <div>
            <div style={{ color: '#3D2B1F', fontWeight: 700, fontSize: 14 }}>
              {isCreatingNewPage ? 'Ready to Create New Post Brand Page' : 'Ready to Publish Materials Hub'}
            </div>
            <div style={{ color: '#8B7355', fontSize: 12 }}>
              {isCreatingNewPage
                ? `Creates and immediately opens dedicated page at ${subdomain}.unool.co/${internalSlug || 'post'}`
                : `Saves brand details and updates your live showcase link on ${subdomain}.unool.co`}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSavePage}
          disabled={saving}
          className="un-btn un-btn-primary"
          style={{ minWidth: 170, fontSize: 13.5, background: isCreatingNewPage ? '#DF5B4C' : undefined, borderColor: isCreatingNewPage ? '#DF5B4C' : undefined }}
        >
          {saving ? (
            <>
              <Loader2 className="animate-spin" size={16} />
              <span>{isCreatingNewPage ? 'Creating Page...' : 'Publishing Hub...'}</span>
            </>
          ) : (
            <>
              <Check size={16} />
              <span>{isCreatingNewPage ? 'Save & Create Brand Page' : 'Save & Update Showcase'}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
