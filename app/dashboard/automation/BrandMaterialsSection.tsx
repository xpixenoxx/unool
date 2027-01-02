'use client';

import React, { useState, useEffect, useRef } from 'react';
import { FeatureDiscoveryCallout, useFeatureHint } from './FeatureDiscoveryCallout';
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
  PenTool,
  Eye,
  Palette,
  Instagram,
  Search,
  RotateCw,
  CheckCircle2,
  Link2,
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
  refreshToken?: number;
  hideRefreshButton?: boolean;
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
  refreshToken = 0,
  hideRefreshButton = false,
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

  // UI-local filter & mobile rail navigation state
  const [pageSearchQuery, setPageSearchQuery] = useState<string>('');
  const [pageFilter, setPageFilter] = useState<'all' | 'linked' | 'unlinked'>('all');
  const [postFilter, setPostFilter] = useState<'all' | 'linked'>('all');
  const [mobilePagesOpen, setMobilePagesOpen] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const scrollToStep = (stepId: string) => {
    if (typeof document === 'undefined') return;
    const target = document.getElementById(stepId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const getPageLinkedCount = (p: BrandMaterialsPageData): number =>
    (Array.isArray(p.linked_posts) ? p.linked_posts.length : 0) ||
    (Array.isArray(p.theme?.linked_posts) ? p.theme!.linked_posts!.length : 0);

  const getPageUrl = (p: BrandMaterialsPageData): string => {
    const pFirstMat = p.materials && p.materials.length > 0 ? p.materials[0] : null;
    const pItemQuery = getItemQueryParam(pFirstMat);
    return `https://${subdomain}.unool.co/${p.slug && p.slug !== 'showcase' ? p.slug : pItemQuery ? `?${pItemQuery}` : ''}`;
  };

  const getPageInitials = (label: string): string => {
    const cleaned = (label || 'BM').trim().replace(/[^a-zA-Z0-9\s]/g, '');
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return (words[0] || 'BM').slice(0, 2).toUpperCase();
  };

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
  }, [workspaceId, platform, refreshToken]);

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
    setMobilePagesOpen(false);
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
    setMobilePagesOpen(false);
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
      <div className="bm-studio" aria-busy="true" aria-label="Loading Brand and Materials Studio">
        <div className="bm-rail" style={{ gap: 12 }}>
          <div className="bm-skeleton-block" style={{ height: 24, width: '60%' }} />
          <div className="bm-skeleton-block" style={{ height: 38, width: '100%' }} />
          <div className="bm-skeleton-block" style={{ height: 34, width: '100%' }} />
          <div className="bm-skeleton-block" style={{ height: 30, width: '100%', borderRadius: 9999 }} />
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="bm-skeleton-block" style={{ height: 64, width: '100%', borderRadius: 13 }} />
          ))}
        </div>
        <div className="bm-editor-stack">
          <div className="bm-command-bar" style={{ position: 'static' }}>
            <div className="bm-skeleton-block" style={{ height: 30, width: '52%' }} />
            <div className="bm-skeleton-block" style={{ height: 38, width: '100%', borderRadius: 12 }} />
            <div className="bm-skeleton-block" style={{ height: 26, width: '68%', borderRadius: 9999 }} />
          </div>
          <div className="bm-step-card">
            <div className="bm-skeleton-block" style={{ height: 22, width: '36%', marginBottom: 18 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div className="bm-skeleton-block" style={{ height: 42 }} />
              <div className="bm-skeleton-block" style={{ height: 42 }} />
            </div>
            <div className="bm-skeleton-block" style={{ height: 92, marginTop: 14 }} />
          </div>
          <div className="bm-step-card">
            <div className="bm-skeleton-block" style={{ height: 22, width: '40%', marginBottom: 16 }} />
            <div className="bm-skeleton-block" style={{ height: 90, borderRadius: 15 }} />
          </div>
        </div>
      </div>
    );
  }

  const normalizedPageSearch = pageSearchQuery.trim().toLowerCase();
  const filteredPages = pages.filter((p) => {
    const linkedCount = getPageLinkedCount(p);
    if (pageFilter === 'linked' && linkedCount === 0) return false;
    if (pageFilter === 'unlinked' && linkedCount > 0) return false;
    if (!normalizedPageSearch) return true;
    return (
      (p.title && p.title.toLowerCase().includes(normalizedPageSearch)) ||
      (p.slug && p.slug.toLowerCase().includes(normalizedPageSearch)) ||
      (p.tagline && p.tagline.toLowerCase().includes(normalizedPageSearch))
    );
  });

  const filteredPosts = publishedPosts.filter((p) => {
    if (postFilter === 'linked' && !linkedPostIds.includes(p.id)) return false;
    if (!postSearchQuery.trim()) return true;
    const q = postSearchQuery.toLowerCase();
    return (
      (p.caption && p.caption.toLowerCase().includes(q)) ||
      (p.id && p.id.toLowerCase().includes(q)) ||
      (p.permalink && p.permalink.toLowerCase().includes(q))
    );
  });

  const activePageTitle = title.trim() || (isCreatingNewPage ? 'Untitled New Page' : activePageSlug || 'Brand Showcase');
  const detailsComplete = Boolean(title.trim());
  const materialsComplete = materials.length > 0;
  const postsComplete = linkedPostIds.length > 0;
  const funnelActiveCount =
    (funnel.capture_email ? 1 : 0) +
    (funnel.capture_phone ? 1 : 0) +
    (!isFacebook && funnel.require_follow ? 1 : 0) +
    (!isFacebook && funnel.nudge_enabled ? 1 : 0);

  return (
    <div className="bm-studio">
      {/* ── Left Sticky Workspace Rail: Your Pages ── */}
      <aside className="bm-rail" aria-label="Brand and Post Pages">
        <div className="bm-rail-header">
          <div style={{ minWidth: 0 }}>
            <h2 className="bm-rail-title un-editorial-font">Your Pages</h2>
            <p className="bm-rail-subtitle">
              One resource page per {platformLabel} post or offer
            </p>
          </div>
          <span className="bm-rail-count" aria-label={`${pages.length} total pages`}>
            {pages.length}
          </span>
        </div>

        <button
          type="button"
          className="bm-rail-mobile-toggle"
          onClick={() => setMobilePagesOpen((prev) => !prev)}
          aria-expanded={mobilePagesOpen}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <Layers size={14} style={{ color: '#C85A32', flexShrink: 0 }} aria-hidden="true" />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {mobilePagesOpen ? 'Hide Pages List' : `Switch Page (${pages.length})`}
            </span>
          </span>
          {mobilePagesOpen ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
        </button>

        <div className={`bm-rail-body ${mobilePagesOpen ? '' : 'collapsed-mobile'}`}>
          <button
            type="button"
            onClick={() => startNewPostPage()}
            className="bm-create-btn"
            title="Create a dedicated materials page for a new post"
          >
            <Plus size={15} aria-hidden="true" />
            <span>
              <span className="bm-sr-only">+ </span>Create Page for New Post
            </span>
          </button>

          <div className="bm-search-wrap">
            <Search size={14} className="bm-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="bm-search-input"
              aria-label="Filter pages by title or slug"
              placeholder="Filter pages or /slug..."
              value={pageSearchQuery}
              onChange={(e) => setPageSearchQuery(e.target.value)}
            />
            {pageSearchQuery && (
              <button
                type="button"
                className="bm-search-clear"
                aria-label="Clear page search"
                onClick={() => setPageSearchQuery('')}
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="bm-segmented" role="group" aria-label="Filter pages by post link status">
            {([
              { id: 'all', label: 'All' },
              { id: 'linked', label: 'Linked' },
              { id: 'unlinked', label: 'Unlinked' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`bm-seg-pill ${pageFilter === tab.id ? 'active' : ''}`}
                aria-pressed={pageFilter === tab.id}
                onClick={() => setPageFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="bm-rail-list" role="list">
            {isCreatingNewPage && (
              <div className="bm-page-row draft" role="listitem">
                <div className="bm-page-thumb" style={{ background: '#D1FAE5', borderColor: '#6EE7B7', color: '#065F46' }}>
                  <Plus size={16} aria-hidden="true" />
                </div>
                <div className="bm-page-meta">
                  <div className="bm-page-name" style={{ color: '#065F46' }}>
                    {title.trim() || 'New Post Page'}
                  </div>
                  <div className="bm-page-slug" style={{ color: '#047857' }}>
                    /{resolveTargetSlug()}
                  </div>
                  <div className="bm-page-badges">
                    <span className="bm-link-pill" style={{ background: '#FFFFFF', color: '#065F46', border: '1px solid #6EE7B7' }}>
                      Draft • Unsaved
                    </span>
                  </div>
                </div>
              </div>
            )}

            {filteredPages.length === 0 ? (
              <div className="bm-rail-empty">
                <div>{pages.length === 0 ? 'No pages created yet.' : 'No pages match your filter.'}</div>
                {(pageSearchQuery || pageFilter !== 'all') && (
                  <button
                    type="button"
                    className="bm-rail-reset-btn"
                    onClick={() => {
                      setPageSearchQuery('');
                      setPageFilter('all');
                    }}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            ) : (
              filteredPages.map((p, idx) => {
                const isSelected = !isCreatingNewPage && (internalSlug === p.slug || activePageSlug === p.slug);
                const pUrl = getPageUrl(p);
                const pLinkedCount = getPageLinkedCount(p);
                const firstImage = (p.materials || []).find((m) => m.type === 'image' && (m.thumbnailUrl || m.url));
                const slugLabel = p.slug && p.slug !== 'showcase' ? `/${p.slug}` : '/default-showcase';

                return (
                  <div
                    key={p.id || p.slug || idx}
                    className={`bm-page-row ${isSelected ? 'active' : ''}`}
                    role="listitem"
                  >
                    <button
                      type="button"
                      className="bm-page-row-main"
                      onClick={() => selectPage(p)}
                      aria-current={isSelected ? 'true' : undefined}
                    >
                      <span className="bm-page-thumb" aria-hidden="true">
                        {firstImage ? (
                          <img src={maskCloudflareUrl(firstImage.thumbnailUrl || firstImage.url)} alt="" />
                        ) : (
                          getPageInitials(p.title || p.slug || 'BM')
                        )}
                      </span>
                      <span className="bm-page-meta">
                        <span className="bm-page-name" style={{ display: 'block' }} title={p.title || p.slug || 'Showcase'}>
                          {p.title || 'Untitled Page'}
                        </span>
                        <span className="bm-page-slug" style={{ display: 'block' }} title={slugLabel}>
                          {slugLabel}
                        </span>
                        <span className="bm-page-badges">
                          <span>{p.materials?.length || 0} {p.materials?.length === 1 ? 'file' : 'files'}</span>
                          <span aria-hidden="true">•</span>
                          <span className={`bm-link-pill ${pLinkedCount > 0 ? 'linked' : 'unlinked'}`}>
                            {pLinkedCount > 0 ? `${pLinkedCount} linked` : 'Unlinked'}
                          </span>
                        </span>
                      </span>
                    </button>

                    <div className="bm-page-actions">
                      <button
                        type="button"
                        className="bm-mini-icon-btn"
                        aria-label={`Copy URL for ${p.title || p.slug || 'page'}`}
                        title="Copy page URL"
                        onClick={(e) => {
                          e.stopPropagation();
                          copyLink(pUrl);
                        }}
                      >
                        <Copy size={12} aria-hidden="true" />
                      </button>
                      <a
                        href={pUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bm-mini-icon-btn"
                        aria-label={`Open live page for ${p.title || p.slug || 'page'}`}
                        title="Open live page"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                      {pages.length > 1 && (
                        <button
                          type="button"
                          className="bm-mini-icon-btn danger"
                          aria-label={`Delete ${p.title || p.slug || 'page'}`}
                          title="Delete page"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePage(p.slug || '');
                          }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </aside>

      {/* ── Right Studio Main Column ── */}
      <div className="bm-editor-stack">
        {/* ── Sticky Frosted Command Bar ── */}
        <header className="bm-command-bar">
          <div className="bm-cmd-top">
            <div className="bm-cmd-heading-group">
              <span className={`bm-status-pill ${isCreatingNewPage ? 'draft' : 'live'}`}>
                <span className="bm-status-dot" aria-hidden="true" />
                {isCreatingNewPage ? 'New Draft' : 'Live Page'}
              </span>
              <h1 className="bm-cmd-title un-editorial-font" title={activePageTitle}>
                {activePageTitle}
              </h1>
            </div>

            <div className="bm-cmd-actions">
              {!isCreatingNewPage && pages.length > 1 && (
                <button
                  type="button"
                  className="bm-btn-icon danger"
                  aria-label="Delete current page"
                  title="Delete this page"
                  onClick={() => handleDeletePage(internalSlug || activePageSlug || '')}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={handleSavePage}
                disabled={saving}
                className="bm-btn-save"
              >
                {saving ? (
                  <>
                    <Loader2 className="animate-spin" size={14} aria-hidden="true" />
                    <span>{isCreatingNewPage ? 'Creating...' : 'Publishing...'}</span>
                  </>
                ) : (
                  <>
                    <Check size={14} aria-hidden="true" />
                    <span>{isCreatingNewPage ? 'Save & Create Page' : 'Save & Update Showcase'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="bm-url-row">
            <a
              href={livePageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="bm-url-link"
              title={livePageUrl}
            >
              <Link2 size={13} style={{ color: '#9F3C16', flexShrink: 0 }} aria-hidden="true" />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{livePageUrl}</span>
            </a>
            <div className="bm-url-actions">
              <button type="button" onClick={() => copyLink(livePageUrl)} className="bm-btn-outline">
                {copied ? <Check size={13} style={{ color: '#059669' }} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{copied ? 'Copied' : 'Copy URL'}</span>
              </button>
              <a
                href={livePageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="bm-btn-outline"
              >
                <ExternalLink size={13} aria-hidden="true" />
                <span>Open Page</span>
              </a>
            </div>
          </div>

          <nav className="bm-step-nav" aria-label="Jump to studio section">
            <button
              type="button"
              className={`bm-step-chip ${detailsComplete ? 'done' : ''}`}
              onClick={() => scrollToStep('bm-step-details')}
            >
              <span className="bm-step-chip-dot" aria-hidden="true">
                {detailsComplete ? <CheckCircle2 size={13} /> : <span className="bm-step-chip-num">01</span>}
              </span>
              <span>01 Details</span>
            </button>
            <button
              type="button"
              className={`bm-step-chip ${materialsComplete ? 'done' : ''}`}
              onClick={() => scrollToStep('bm-step-materials')}
            >
              <span className="bm-step-chip-dot" aria-hidden="true">
                {materialsComplete ? <CheckCircle2 size={13} /> : <span className="bm-step-chip-num">02</span>}
              </span>
              <span>02 Materials ({materials.length})</span>
            </button>
            <button
              type="button"
              className={`bm-step-chip ${postsComplete ? 'done' : ''}`}
              onClick={() => scrollToStep('bm-step-posts')}
            >
              <span className="bm-step-chip-dot" aria-hidden="true">
                {postsComplete ? <CheckCircle2 size={13} /> : <span className="bm-step-chip-num">03</span>}
              </span>
              <span>03 Posts ({linkedPostIds.length})</span>
            </button>
            <button
              type="button"
              className={`bm-step-chip ${funnelActiveCount > 0 ? 'done' : ''}`}
              onClick={() => scrollToStep('bm-step-funnel')}
            >
              <span className="bm-step-chip-dot" aria-hidden="true">
                {funnelActiveCount > 0 ? <CheckCircle2 size={13} /> : <span className="bm-step-chip-num">04</span>}
              </span>
              <span>04 Lead Capture{funnelActiveCount > 0 ? ` (${funnelActiveCount})` : ''}</span>
            </button>
          </nav>
        </header>

        {/* ── Top-Visible Save Error Banner ── */}
        {saveError && (
          <div role="alert" className="bm-error-banner">
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontWeight: 700 }}>{saveError.message}</div>
              {saveError.code === 'PLAN_LIMIT_EXCEEDED' && (
                <div style={{ fontSize: 12, marginTop: 4, color: '#7F1D1D' }}>
                  {pages.length > 0
                    ? 'You can select an existing brand page in the sidebar to edit or link posts, or upgrade your plan to add more pages.'
                    : 'Upgrade your plan to unlock brand materials pages.'}
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {saveError.code === 'PLAN_LIMIT_EXCEEDED' && (
                <a
                  href="/dashboard/billing"
                  className="un-btn un-btn-primary"
                  style={{ fontSize: 12, padding: '6px 12px', textDecoration: 'none' }}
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
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* ── Success Celebration Banner ── */}
        {successBanner && (
          <div className="bm-success-banner" role="status">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: '1 1 260px' }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  background: '#10B981',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <CheckCircle2 size={20} aria-hidden="true" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ color: '#065F46', fontWeight: 800, fontSize: 15 }}>
                  Page Created &amp; Live!
                </div>
                <div style={{ color: '#047857', fontSize: 12.5, marginTop: 2, wordBreak: 'break-all' }}>
                  Active at{' '}
                  <a href={successBanner} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700, textDecoration: 'underline', color: '#065F46' }}>
                    {successBanner}
                  </a>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => copyLink(successBanner)} className="bm-btn-outline">
                {copied ? <Check size={13} style={{ color: '#059669' }} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{copied ? 'Copied' : 'Copy Page Link'}</span>
              </button>
              <a
                href={successBanner}
                target="_blank"
                rel="noopener noreferrer"
                className="bm-btn-save"
                style={{ background: '#059669', borderColor: '#047857', textDecoration: 'none' }}
              >
                <span>View Created Page</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <button
                type="button"
                onClick={() => startNewPostPage()}
                className="bm-btn-outline"
                style={{ borderColor: '#A7F3D0', color: '#065F46' }}
              >
                <Plus size={13} aria-hidden="true" />
                <span>Create Another</span>
              </button>
            </div>
          </div>
        )}

        {/* ── STEP 01: Page Details & Style ── */}
        <section id="bm-step-details" className="bm-step-card" aria-labelledby="bm-heading-details">
          <div className="bm-step-header">
            <div className="bm-step-title-wrap">
              <span className="bm-step-num" aria-hidden="true">01</span>
              <div>
                <h2 id="bm-heading-details" className="bm-step-title un-editorial-font">
                  Page Details &amp; Style
                </h2>
                <p className="bm-step-desc">
                  Set the headline, story, and visual theme visitors see when this page is shared in DMs.
                </p>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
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
              <label htmlFor="bm-page-title" className="un-label">
                Brand / Product Showcase Title
              </label>
              <input
                id="bm-page-title"
                type="text"
                className="un-input"
                placeholder="e.g. Aura Skincare & Daily Essentials"
                value={title}
                onChange={(e) => {
                  if (e.target.value.trim()) brandMaterialsHint.complete();
                  setTitle(e.target.value);
                }}
              />
            </div>

            <div className="un-field" style={{ marginBottom: 0 }}>
              <label htmlFor="bm-page-tagline" className="un-label">
                Short Tagline
              </label>
              <input
                id="bm-page-tagline"
                type="text"
                className="un-input"
                placeholder="e.g. Official lookbook, catalogue, and brand guides"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
              />
            </div>
          </div>

          <div className="un-field" style={{ marginTop: 14, marginBottom: 0 }}>
            <label htmlFor="bm-page-desc" className="un-label">
              Brand Story &amp; Product Overview
            </label>
            <textarea
              id="bm-page-desc"
              className="un-input un-textarea"
              style={{ minHeight: 86 }}
              placeholder="Share context about your brand, product line, and what resources are included on this page."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #F0EAE1' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 8 }}>
              <Palette size={14} style={{ color: '#9F3C16' }} aria-hidden="true" />
              <label htmlFor="bm-template-select" className="un-label" style={{ marginBottom: 0 }}>
                Showcase Template &amp; Design Style
              </label>
            </div>

            <div className="bm-template-row">
              <select
                id="bm-template-select"
                className="un-input"
                aria-label="Brand materials template style"
                value={selectedTemplate}
                onChange={(e) => setSelectedTemplate(e.target.value)}
                style={{ fontSize: 13, background: '#FFFDF9', cursor: 'pointer', height: 40 }}
              >
                <option value="auto">Auto (Matches Live Profile — {liveTemplateName || 'The Voice'})</option>
                <optgroup label="Influencer">
                  <option value="the-voice">The Voice (Editorial &amp; Storyteller)</option>
                  <option value="the-aesthete">The Aesthete (Luxury Curated Magazine)</option>
                  <option value="the-creator">The Creator (Vibrant Motion &amp; Video)</option>
                </optgroup>
                <optgroup label="Individual">
                  <option value="lover">The Lover (Romantic, Emotional &amp; Journal)</option>
                  <option value="lone">The Lone (Quiet Cinematic Solitude)</option>
                  <option value="energy">The Energy (Discipline &amp; High Voltage)</option>
                </optgroup>
                <optgroup label="Startup">
                  <option value="rebellion">The Rebellion (Disruptive Crimson)</option>
                  <option value="vision">The Vision (Cyber Blue Intelligence)</option>
                  <option value="human">The Human (Warm Organic Terracotta)</option>
                </optgroup>
                <optgroup label="Agency">
                  <option value="the-studio">The Studio (High-End Design Editorial)</option>
                  <option value="the-machine">The Machine (Data-Driven Performance)</option>
                  <option value="the-club">The Club (Culture &amp; Creator Lounge)</option>
                </optgroup>
                <optgroup label="Entrepreneur">
                  <option value="the-builder">The Builder (Productivity Blueprint)</option>
                  <option value="the-visionary">The Visionary (Executive Champagne Gold)</option>
                  <option value="the-hustler">The Hustler (High-Speed Hyper Rose)</option>
                </optgroup>
              </select>

              <div className="bm-template-actions">
                <span className="bm-theme-badge">
                  <span className="bm-theme-badge-dot" aria-hidden="true" />
                  <span>Live: {liveTemplateName || 'The Voice'}</span>
                </span>
                <a
                  href={`${livePageUrl}${selectedTemplate !== 'auto' ? (livePageUrl.includes('?') ? `&template=${selectedTemplate}` : `?template=${selectedTemplate}`) : ''}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bm-btn-outline"
                  style={{ height: 40, padding: '0 14px' }}
                  title="Preview this page with the selected template style"
                >
                  <Eye size={14} aria-hidden="true" />
                  <span>Preview Style</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* ── STEP 02: Materials & Assets ── */}
        <section id="bm-step-materials" className="bm-step-card" aria-labelledby="bm-heading-materials">
          <div className="bm-step-header">
            <div className="bm-step-title-wrap">
              <span className="bm-step-num" aria-hidden="true">02</span>
              <div>
                <h2 id="bm-heading-materials" className="bm-step-title un-editorial-font">
                  Materials &amp; Assets
                </h2>
                <p className="bm-step-desc">
                  Upload PDFs, images, or docs, paste screenshots, or write notes directly inside this page.
                </p>
              </div>
            </div>
            <div className="bm-step-actions">
              <button
                type="button"
                onClick={handleOpenTextMode}
                className="bm-btn-outline"
              >
                <PenTool size={13} aria-hidden="true" />
                <span>Write Note</span>
              </button>
              <button
                type="button"
                onClick={() => setAddBoxOpen(!addBoxOpen)}
                className="bm-btn-save"
                style={{ padding: '7px 14px', fontSize: 12 }}
              >
                {addBoxOpen ? <ChevronUp size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                <span>{addBoxOpen ? 'Close Form' : 'Add Material'}</span>
              </button>
            </div>
          </div>

          {/* ── Compact Horizontal Drag & Drop + Direct Paste Zone ── */}
          <div
            tabIndex={0}
            onPaste={handleContainerPaste}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`bm-dropzone ${isDraggingOver ? 'dragging' : ''}`}
          >
            <input
              type="file"
              ref={fileInputRef}
              style={{ display: 'none' }}
              accept="image/*,application/pdf,text/*,.doc,.docx"
              onChange={handleFileInputChange}
            />
            <div className="bm-dropzone-info">
              <div className="bm-dropzone-icon" aria-hidden="true">
                {uploading ? <Loader2 className="animate-spin" size={18} /> : <Upload size={18} />}
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="bm-dropzone-title">
                  {uploading
                    ? 'Uploading asset to secure storage...'
                    : isDraggingOver
                    ? 'Drop file here to add it'
                    : 'Drop files, paste screenshots, or write notes'}
                </div>
                <div className="bm-dropzone-sub">
                  Supports images, PDFs, Word docs, or press <kbd className="bm-kbd">Ctrl+V</kbd> to paste text directly.
                </div>
              </div>
            </div>

            <div className="bm-dropzone-actions">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="bm-btn-outline"
              >
                <Upload size={13} aria-hidden="true" />
                <span>Browse Files</span>
              </button>
              <button
                type="button"
                onClick={handleOpenTextMode}
                className="bm-btn-outline"
              >
                <PenTool size={13} aria-hidden="true" />
                <span>Write Note</span>
              </button>
            </div>
          </div>

          {pasteNotice && (
            <div
              role="status"
              style={{
                background: '#ECFDF5',
                border: '1px solid #6EE7B7',
                borderRadius: 12,
                padding: '9px 14px',
                marginBottom: 14,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: '#065F46',
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>{pasteNotice}</span>
            </div>
          )}

          {/* ── Expandable Inline Add Material Composer ── */}
          {addBoxOpen && (
            <div className="bm-composer">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#3D2B1F' }}>
                  Add New Showcase Material
                </div>
                <button
                  type="button"
                  onClick={() => setAddBoxOpen(false)}
                  aria-label="Close add material form"
                  className="bm-mini-icon-btn"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <div className="bm-type-tabs" role="group" aria-label="Material type">
                {[
                  { id: 'image', label: 'Image', icon: <ImageIcon size={14} aria-hidden="true" /> },
                  { id: 'text', label: 'Write Note', icon: <PenTool size={14} aria-hidden="true" /> },
                  { id: 'pdf', label: 'PDF', icon: <FileText size={14} aria-hidden="true" /> },
                  { id: 'doc', label: 'Doc', icon: <File size={14} aria-hidden="true" /> },
                  { id: 'website', label: 'Link', icon: <Globe size={14} aria-hidden="true" /> },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMatType(t.id as any)}
                    className={`bm-type-tab ${matType === t.id ? 'active' : ''}`}
                    aria-pressed={matType === t.id}
                  >
                    {t.icon}
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>

              {matType === 'text' ? (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-title-text" className="un-label">Title / Heading *</label>
                      <input
                        id="bm-mat-title-text"
                        type="text"
                        className="un-input"
                        placeholder="e.g. Care Instructions, Brand Story, or Size Guide"
                        value={matTitle}
                        onChange={(e) => setMatTitle(e.target.value)}
                      />
                    </div>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-cat-text" className="un-label">Category</label>
                      <input
                        id="bm-mat-cat-text"
                        type="text"
                        className="un-input"
                        placeholder="e.g. Guide, Story, FAQ"
                        value={matCategory}
                        onChange={(e) => setMatCategory(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="un-field" style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                      <label htmlFor="bm-mat-content" className="un-label" style={{ marginBottom: 0 }}>
                        Note Content / Story / Guide *
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        <button type="button" onClick={() => insertFormatting('# ')} className="bm-btn-outline" style={{ padding: '2px 8px', fontSize: 11 }} title="Insert Heading">H1</button>
                        <button type="button" onClick={() => insertFormatting('## ')} className="bm-btn-outline" style={{ padding: '2px 8px', fontSize: 11 }} title="Insert Subheading">H2</button>
                        <button type="button" onClick={() => insertFormatting('• ')} className="bm-btn-outline" style={{ padding: '2px 8px', fontSize: 11 }} title="Insert Bullet Point">• Bullet</button>
                        <button type="button" onClick={() => insertFormatting('**', '**')} className="bm-btn-outline" style={{ padding: '2px 8px', fontSize: 11, fontWeight: 700 }} title="Bold Text">B</button>
                        <button type="button" onClick={handlePasteFromClipboard} className="bm-btn-outline" style={{ padding: '2px 9px', fontSize: 11 }} title="Paste from clipboard">
                          <ClipboardPaste size={12} aria-hidden="true" />
                          <span>Paste</span>
                        </button>
                        {matContent && (
                          <button
                            type="button"
                            onClick={() => setMatContent('')}
                            style={{ background: 'transparent', border: 'none', color: '#6B5641', fontSize: 11, cursor: 'pointer', textDecoration: 'underline' }}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      id="bm-mat-content"
                      ref={textareaRef}
                      className="un-input un-textarea"
                      style={{ minHeight: 140, fontFamily: 'inherit', lineHeight: 1.6 }}
                      placeholder="Type your notes, product details, craft guide, FAQ, or brand story directly here...&#10;&#10;Supports headings (#), bullet lists (- or •), bold (**text**), or simple paragraphs."
                      value={matContent}
                      onChange={(e) => setMatContent(e.target.value)}
                      onBlur={() => {
                        if (!matTitle.trim() && matContent.trim()) {
                          setMatTitle(deriveTitleFromText(matContent));
                        }
                      }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, fontSize: 11, color: '#6B5641', flexWrap: 'wrap', gap: 6 }}>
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
                    <label htmlFor="bm-mat-desc-text" className="un-label">Brief Description</label>
                    <input
                      id="bm-mat-desc-text"
                      type="text"
                      className="un-input"
                      placeholder="Short summary for viewers"
                      value={matDesc}
                      onChange={(e) => setMatDesc(e.target.value)}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-title" className="un-label">Title / Heading *</label>
                      <input
                        id="bm-mat-title"
                        type="text"
                        className="un-input"
                        placeholder="e.g. Lookbook PDF, Size Guide, or Product Link"
                        value={matTitle}
                        onChange={(e) => setMatTitle(e.target.value)}
                      />
                    </div>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-url" className="un-label">Asset URL or Uploaded Link *</label>
                      <input
                        id="bm-mat-url"
                        type="text"
                        className="un-input"
                        placeholder="https://... (or use Browse Files above)"
                        value={matUrl}
                        onChange={(e) => setMatUrl(maskCloudflareUrl(e.target.value))}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-desc" className="un-label">Brief Description</label>
                      <input
                        id="bm-mat-desc"
                        type="text"
                        className="un-input"
                        placeholder="Short summary for viewers"
                        value={matDesc}
                        onChange={(e) => setMatDesc(e.target.value)}
                      />
                    </div>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-cat" className="un-label">Category</label>
                      <input
                        id="bm-mat-cat"
                        type="text"
                        className="un-input"
                        placeholder="e.g. Lookbook, Guide"
                        value={matCategory}
                        onChange={(e) => setMatCategory(e.target.value)}
                      />
                    </div>
                    <div className="un-field" style={{ marginBottom: 0 }}>
                      <label htmlFor="bm-mat-size" className="un-label">Size / Format</label>
                      <input
                        id="bm-mat-size"
                        type="text"
                        className="un-input"
                        placeholder="e.g. 2.4 MB"
                        value={matSize}
                        onChange={(e) => setMatSize(e.target.value)}
                      />
                    </div>
                  </div>
                </>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
                <button type="button" onClick={() => setAddBoxOpen(false)} className="bm-btn-outline">
                  Cancel
                </button>
                <button type="button" onClick={handleAddMaterial} className="bm-btn-save" style={{ padding: '7px 14px', fontSize: 12 }}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Add to Showcase</span>
                </button>
              </div>
            </div>
          )}

          {/* ── Materials 2-Column Grid ── */}
          {materials.length === 0 ? (
            <div className="bm-rail-empty" style={{ padding: '26px 18px' }}>
              <div style={{ fontWeight: 700, color: '#3D2B1F', marginBottom: 3 }}>
                No materials added yet
              </div>
              <div>
                Drop a file into the zone above, click <strong>Write Note</strong>, or use <strong>Add Material</strong>.
              </div>
            </div>
          ) : (
            <div className="bm-material-grid">
              {materials.map((item, idx) => (
                <div key={item.id || idx} className="bm-material-tile">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: 1 }}>
                    <div className={`bm-material-thumb ${item.type}`}>
                      {item.type === 'image' && (item.thumbnailUrl || item.url) ? (
                        <img src={item.thumbnailUrl || item.url} alt={item.title} />
                      ) : item.type === 'image' ? (
                        <ImageIcon size={18} aria-hidden="true" />
                      ) : item.type === 'text' ? (
                        <AlignLeft size={18} aria-hidden="true" />
                      ) : item.type === 'pdf' ? (
                        <FileText size={18} aria-hidden="true" />
                      ) : item.type === 'doc' ? (
                        <File size={18} aria-hidden="true" />
                      ) : (
                        <Globe size={18} aria-hidden="true" />
                      )}
                    </div>
                    <div className="bm-material-info">
                      <div className="bm-material-title" title={item.title}>
                        {item.title}
                      </div>
                      {item.type === 'text' && (item.content || item.description) && (
                        <div className="bm-material-preview">
                          {item.content || item.description}
                        </div>
                      )}
                      <div className="bm-material-meta">
                        <span className="bm-material-type-tag">{item.type}</span>
                        {item.size && <span>• {item.size}</span>}
                        {item.category && <span>• {item.category}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="bm-material-actions">
                    {item.type === 'text' && (
                      <button
                        type="button"
                        onClick={() => copyItemContent(item)}
                        className="bm-asset-btn note"
                        aria-label={`Copy text content for ${item.title}`}
                        title="Copy note text to clipboard"
                      >
                        {copiedContentId === item.id ? <Check size={13} style={{ color: '#059669' }} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => copyAssetLink(item)}
                      className="bm-asset-btn"
                      aria-label={`Copy direct link for ${item.title}`}
                      title="Copy direct showcase link for this asset"
                    >
                      {copiedItemId === item.id ? <Check size={13} style={{ color: '#059669' }} aria-hidden="true" /> : <Share2 size={13} aria-hidden="true" />}
                    </button>
                    {item.url && (
                      <a
                        href={maskCloudflareUrl(item.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bm-asset-btn"
                        aria-label={`Open ${item.title}`}
                        title="Preview Asset"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteMaterial(item.id)}
                      className="bm-asset-btn danger"
                      aria-label={`Delete ${item.title}`}
                      title="Delete Asset"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ── STEP 03: Connect to Published Posts ── */}
        <section
          id="bm-step-posts"
          className="bm-step-card"
          aria-labelledby="bm-heading-posts"
          style={linkedPostIds.length > 0 ? { borderColor: isFacebook ? '#BFDBFE' : '#E7BFA9' } : undefined}
        >
          <div className="bm-step-header">
            <div className="bm-step-title-wrap">
              <span className="bm-step-num" aria-hidden="true">03</span>
              <div style={{ minWidth: 0 }}>
                <div className="bm-step-heading-row">
                  <h2 id="bm-heading-posts" className="bm-step-title un-editorial-font">
                    Connect to Published {platformLabel} Posts
                  </h2>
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
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} aria-hidden="true" />
                      {isFacebook ? instagramUsername || 'Facebook Page' : `@${instagramUsername || 'instagram'}`} Connected
                    </span>
                  ) : (
                    <a href="/dashboard/settings" className="bm-btn-outline" style={{ fontSize: 11, padding: '3px 9px' }}>
                      Connect {platformLabel}
                    </a>
                  )}
                </div>
                <p className="bm-step-desc">
                  Choose which {platformLabel} posts automatically DM this exact page ({title.trim() || activePageSlug}) when someone comments.
                </p>
              </div>
            </div>

            <div className="bm-step-actions">
              {publishedPosts.length > 0 && (
                <button
                  type="button"
                  onClick={handleLinkAllPosts}
                  className="bm-btn-outline"
                  title="Link or unlink all published posts"
                >
                  {publishedPosts.every((p) => linkedPostIds.includes(p.id))
                    ? 'Unlink All Posts'
                    : 'Link All Published Posts'}
                </button>
              )}
              {!hideRefreshButton && (
                <button
                  type="button"
                  onClick={loadInstagramPosts}
                  className="bm-btn-icon"
                  aria-label={`Refresh published posts from ${platformLabel}`}
                  title={`Refresh published posts from ${platformLabel}`}
                  style={{ width: 34, height: 34 }}
                >
                  <RotateCw size={13} className={loadingPosts ? 'animate-spin' : ''} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={handleSavePostLinksOnly}
                disabled={savingPostLinks}
                className="bm-btn-save"
                style={{
                  padding: '7px 14px',
                  fontSize: 12,
                  background: isFacebook ? '#1877F2' : '#C85A32',
                  borderColor: isFacebook ? '#1462C9' : '#B54F29',
                }}
              >
                {savingPostLinks ? (
                  <>
                    <Loader2 className="animate-spin" size={13} aria-hidden="true" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Check size={13} aria-hidden="true" />
                    <span>Save Post Connections</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {postLinkSavedToast && (
            <div
              role="status"
              style={{
                background: '#ECFDF5',
                border: '1.5px solid #A7F3D0',
                borderRadius: 12,
                padding: '10px 14px',
                fontSize: 13,
                fontWeight: 600,
                color: '#047857',
                marginBottom: 14,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{postLinkSavedToast}</span>
            </div>
          )}

          {/* ── Split Toolbar: Caption Search + Manual Post URL + All/Linked Pills ── */}
          <div className="bm-posts-toolbar">
            <div className="bm-search-wrap" style={{ flex: '1 1 200px' }}>
              <Search size={14} className="bm-search-icon" aria-hidden="true" />
              <input
                type="text"
                aria-label="Search published posts by caption"
                placeholder="Search captions..."
                value={postSearchQuery}
                onChange={(e) => setPostSearchQuery(e.target.value)}
                className="bm-search-input"
                style={{ background: '#FFFFFF' }}
              />
            </div>

            <div style={{ display: 'flex', gap: 6, flex: '1 1 250px', minWidth: 0 }}>
              <input
                type="text"
                aria-label={`Paste ${platformLabel} post URL or ID`}
                placeholder={isFacebook ? 'Paste Facebook post URL or ID...' : 'Paste Instagram post URL or Media ID...'}
                value={manualPostUrl}
                onChange={(e) => setManualPostUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddManualPost();
                  }
                }}
                className="un-input"
                style={{ fontSize: 12.5, padding: '8px 11px', background: '#FFFFFF' }}
              />
              <button
                type="button"
                onClick={handleAddManualPost}
                className="bm-btn-outline"
                style={{ flexShrink: 0 }}
              >
                <Plus size={13} aria-hidden="true" />
                <span>Connect</span>
              </button>
            </div>

            <div className="bm-segmented bm-segmented-2" role="group" aria-label="Filter posts">
              <button
                type="button"
                className={`bm-seg-pill ${postFilter === 'all' ? 'active' : ''}`}
                aria-pressed={postFilter === 'all'}
                onClick={() => setPostFilter('all')}
              >
                All
              </button>
              <button
                type="button"
                className={`bm-seg-pill ${postFilter === 'linked' ? 'active' : ''}`}
                aria-pressed={postFilter === 'linked'}
                onClick={() => setPostFilter('linked')}
              >
                Linked ({linkedPostIds.length})
              </button>
            </div>
          </div>

          {loadingPosts ? (
            <div className="bm-posts-grid" aria-busy="true">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="bm-post-card">
                  <div className="bm-skeleton-block" style={{ height: 118 }} />
                  <div className="bm-skeleton-block" style={{ height: 14, width: '60%' }} />
                  <div className="bm-skeleton-block" style={{ height: 32 }} />
                </div>
              ))}
            </div>
          ) : publishedPosts.length === 0 ? (
            <div className="bm-rail-empty" style={{ padding: '32px 22px' }}>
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
                {renderPlatformIcon(20)}
              </div>
              <div style={{ fontWeight: 700, color: '#3D2B1F', marginBottom: 4, fontSize: 13.5 }}>
                {isInstagramConnected ? 'No published posts found yet' : `${platformLabel} account not connected`}
              </div>
              <p style={{ margin: '0 auto 12px', maxWidth: 440, fontSize: 12.5, lineHeight: 1.5, color: '#6B5641' }}>
                {isInstagramConnected
                  ? `When you publish posts on ${platformLabel} or via UNOOL Composer, they appear here automatically. You can also paste any post link above.`
                  : `Connect your ${platformLabel} account in Settings to sync posts automatically, or paste any post URL above to link it right away.`}
              </p>
              {!isInstagramConnected && (
                <a
                  href="/dashboard/settings"
                  className="bm-btn-save"
                  style={{ textDecoration: 'none', display: 'inline-flex' }}
                >
                  Connect {platformLabel} Account
                </a>
              )}
            </div>
          ) : filteredPosts.length === 0 ? (
            <div className="bm-rail-empty" style={{ padding: '24px 16px' }}>
              <div>No posts match your current search or filter.</div>
              <button
                type="button"
                className="bm-rail-reset-btn"
                onClick={() => {
                  setPostSearchQuery('');
                  setPostFilter('all');
                }}
              >
                Show all posts
              </button>
            </div>
          ) : (
            <div className="bm-posts-grid">
              {filteredPosts.map((post) => {
                const isLinked = linkedPostIds.includes(post.id);
                return (
                  <article
                    key={post.id}
                    className={`bm-post-card ${isLinked ? 'linked' : ''} ${isFacebook ? 'facebook' : ''}`}
                  >
                    <div>
                      <div className="bm-post-media">
                        {post.media_url ? (
                          <img src={post.media_url} alt="Post preview" />
                        ) : (
                          renderPlatformIcon(26, { color: '#C4A265' })
                        )}
                        <span className="bm-post-type-badge">{post.media_type || 'POST'}</span>
                        {post.permalink && (
                          <a
                            href={post.permalink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="bm-post-ext-link"
                            aria-label={`Open post on ${platformLabel}`}
                            title={`Open post on ${platformLabel}`}
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        )}
                      </div>

                      <div className="bm-post-meta-row" style={{ marginTop: 9 }}>
                        <span>
                          {post.timestamp
                            ? new Date(post.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
                            : 'Recent'}
                        </span>
                        <span className="bm-post-id" title={post.id}>
                          ID: {post.id.slice(0, 12)}{post.id.length > 12 ? '...' : ''}
                        </span>
                      </div>

                      <p className="bm-post-caption">
                        {post.caption || 'No caption for this post.'}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => togglePostLink(post.id)}
                      className={`bm-post-toggle ${isLinked ? 'linked' : ''} ${isFacebook ? 'facebook' : ''}`}
                      aria-pressed={isLinked}
                    >
                      {isLinked ? (
                        <>
                          <Check size={13} aria-hidden="true" />
                          <span>Linked to this Page</span>
                        </>
                      ) : (
                        <>
                          <Link2 size={13} aria-hidden="true" />
                          <span>Link to this Page</span>
                        </>
                      )}
                    </button>
                  </article>
                );
              })}
            </div>
          )}

          {publishedPosts.length > 0 && (
            <div className="bm-posts-footer">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {renderPlatformIcon(14, { color: accentHex })}
                <span style={{ fontWeight: 700, color: '#3D2B1F' }}>
                  {linkedPostIds.length} of {publishedPosts.length} post(s) linked to this page
                </span>
              </div>
              <span>
                Commenters on linked posts automatically receive this page via {isFacebook ? 'SignalFB' : 'SignalDM'}.
              </span>
            </div>
          )}
        </section>

        {/* ── STEP 04: DM Lead Capture & Delivery Rules ── */}
        <section id="bm-step-funnel" className="bm-step-card" aria-labelledby="bm-heading-funnel">
          <div className="bm-step-header">
            <div className="bm-step-title-wrap">
              <span className="bm-step-num" aria-hidden="true">04</span>
              <div>
                <h2 id="bm-heading-funnel" className="bm-step-title un-editorial-font">
                  DM Lead Capture &amp; Delivery Rules
                </h2>
                <p className="bm-step-desc">
                  Priority: Post-Specific Campaign → This Post&apos;s Brand &amp; Materials (auto-DMs once per commenter) → Global All-Posts Campaign.
                </p>
              </div>
            </div>
          </div>

          <div className="bm-toggle-grid">
            <label className={`bm-toggle-card ${funnel.capture_email ? 'active' : ''}`}>
              <div style={{ minWidth: 0 }}>
                <div className="bm-toggle-title">Capture Email in DM</div>
                <div className="bm-toggle-desc">
                  Ask commenters for their email address before delivering this page link.
                </div>
              </div>
              <span className="un-capsule-toggle color-gold">
                <input
                  type="checkbox"
                  checked={funnel.capture_email}
                  onChange={(e) => setFunnel((prev) => ({ ...prev, capture_email: e.target.checked }))}
                />
                <span className="un-capsule-track" aria-hidden="true" />
                <span className="un-capsule-thumb" aria-hidden="true" />
              </span>
            </label>

            <label className={`bm-toggle-card ${funnel.capture_phone ? 'active' : ''}`}>
              <div style={{ minWidth: 0 }}>
                <div className="bm-toggle-title">Capture Phone / WhatsApp</div>
                <div className="bm-toggle-desc">
                  Collect a phone or WhatsApp number before sharing the resource link.
                </div>
              </div>
              <span className="un-capsule-toggle color-gold">
                <input
                  type="checkbox"
                  checked={funnel.capture_phone}
                  onChange={(e) => setFunnel((prev) => ({ ...prev, capture_phone: e.target.checked }))}
                />
                <span className="un-capsule-track" aria-hidden="true" />
                <span className="un-capsule-thumb" aria-hidden="true" />
              </span>
            </label>

            {funnel.capture_email && (
              <label className={`bm-toggle-card bm-toggle-subcard ${funnel.send_email_delivery ? 'active' : ''}`}>
                <div style={{ minWidth: 0 }}>
                  <div className="bm-toggle-title">Auto-Send Email Copy</div>
                  <div className="bm-toggle-desc">
                    Automatically email a permanent copy of this showcase page after the lead shares their email.
                  </div>
                </div>
                <span className="un-capsule-toggle color-emerald">
                  <input
                    type="checkbox"
                    checked={funnel.send_email_delivery}
                    onChange={(e) => setFunnel((prev) => ({ ...prev, send_email_delivery: e.target.checked }))}
                  />
                  <span className="un-capsule-track" aria-hidden="true" />
                  <span className="un-capsule-thumb" aria-hidden="true" />
                </span>
              </label>
            )}

            {!isFacebook && (
              <>
                <label className={`bm-toggle-card ${funnel.require_follow ? 'active' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div className="bm-toggle-title">Follow-to-Unlock Gate</div>
                    <div className="bm-toggle-desc">
                      Confirm they follow your Instagram account before unlocking the page link.
                    </div>
                  </div>
                  <span className="un-capsule-toggle color-gold">
                    <input
                      type="checkbox"
                      checked={funnel.require_follow}
                      onChange={(e) => setFunnel((prev) => ({ ...prev, require_follow: e.target.checked }))}
                    />
                    <span className="un-capsule-track" aria-hidden="true" />
                    <span className="un-capsule-thumb" aria-hidden="true" />
                  </span>
                </label>

                <label className={`bm-toggle-card ${funnel.nudge_enabled ? 'active' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div className="bm-toggle-title">3h Unclicked Nudge</div>
                    <div className="bm-toggle-desc">
                      Send one gentle DM reminder if they haven&apos;t clicked this page after 3 hours.
                    </div>
                  </div>
                  <span className="un-capsule-toggle color-gold">
                    <input
                      type="checkbox"
                      checked={funnel.nudge_enabled}
                      onChange={(e) => setFunnel((prev) => ({ ...prev, nudge_enabled: e.target.checked }))}
                    />
                    <span className="un-capsule-track" aria-hidden="true" />
                    <span className="un-capsule-thumb" aria-hidden="true" />
                  </span>
                </label>
              </>
            )}
          </div>

          {(funnel.capture_email || funnel.capture_phone) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 16 }}>
              <label htmlFor="bm-capture-prompt" className="un-label" style={{ marginBottom: 0 }}>
                Lead Capture Prompt (sent before delivering this page&apos;s link)
              </label>
              <textarea
                id="bm-capture-prompt"
                rows={2}
                className="un-input un-textarea"
                style={{ minHeight: 74, background: '#FFFFFF' }}
                value={funnel.capture_prompt}
                onChange={(e) => setFunnel((prev) => ({ ...prev, capture_prompt: e.target.value }))}
                placeholder="Drop your best email below and I will send your permanent copy right away."
              />
            </div>
          )}
        </section>

        {/* ── Calm Bottom Save Summary Bar ── */}
        <div className="bm-save-footer">
          <div className="bm-save-footer-status">
            <span className={`bm-save-dot ${isCreatingNewPage ? 'draft' : ''}`} aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <div style={{ color: '#3D2B1F', fontWeight: 700, fontSize: 13.5 }}>
                {isCreatingNewPage ? 'Ready to create this new post page' : 'Ready to publish updates'}
              </div>
              <div style={{ color: '#6B5641', fontSize: 12, wordBreak: 'break-all' }}>
                {isCreatingNewPage
                  ? `Creates dedicated page at ${subdomain}.unool.co/${resolveTargetSlug()}`
                  : `Saves details, ${materials.length} material(s), ${linkedPostIds.length} linked post(s), and delivery rules`}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSavePage}
            disabled={saving}
            className="bm-btn-save"
            style={{ minWidth: 185, padding: '10px 18px', fontSize: 13 }}
          >
            {saving ? (
              <>
                <Loader2 className="animate-spin" size={15} aria-hidden="true" />
                <span>{isCreatingNewPage ? 'Creating Page...' : 'Publishing Hub...'}</span>
              </>
            ) : (
              <>
                <Check size={15} aria-hidden="true" />
                <span>{isCreatingNewPage ? 'Save & Create Brand Page' : 'Save & Update Showcase'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
