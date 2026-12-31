'use client';

import * as React from 'react';
import {
  Palette,
  Loader2,
  Save,
  RefreshCw,
  Search,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react';
import {
  Box,
  Flex,
  Text,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Badge,
  Button,
  Input,
  Checkbox,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui';
import { MotionBox } from '@/components/ui/motion';
import { SectionGuide } from '@/components/admin/section-guide';
import { cn } from '@/lib/utils';

interface AdminTemplateItem {
  id: string;
  name: string;
  category: string;
  icon: string;
  enabled: boolean;
  activeProfilesCount: number;
}

export default function AdminTemplatesPage() {
  const [templates, setTemplates] = React.useState<AdminTemplateItem[]>([]);
  const [enabledIds, setEnabledIds] = React.useState<Set<string>>(new Set());
  const [fallbackId, setFallbackId] = React.useState<string>('lone');
  const [updatedMeta, setUpdatedMeta] = React.useState<{ by: string | null; at: string | null }>({
    by: null,
    at: null,
  });
  const [savedSnapshot, setSavedSnapshot] = React.useState<string>('');
  const [search, setSearch] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [fallbackAutoSwitchedNotice, setFallbackAutoSwitchedNotice] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const makeSnapshot = (ids: Set<string>, fb: string) =>
    `${Array.from(ids).sort().join(',')}|${fb}`;

  const fetchTemplates = React.useCallback(async () => {
    setLoading(true);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/templates', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to load templates');
      }
      const list: AdminTemplateItem[] = Array.isArray(data.templates) ? data.templates : [];
      const nextEnabled = new Set<string>(
        Array.isArray(data.enabledTemplateIds) ? data.enabledTemplateIds : list.map((t) => t.id)
      );
      const nextFallback = typeof data.fallbackTemplateId === 'string' ? data.fallbackTemplateId : 'lone';
      setTemplates(list);
      setEnabledIds(nextEnabled);
      setFallbackId(nextFallback);
      setUpdatedMeta({ by: data.updatedBy ?? null, at: data.updatedAt ?? null });
      setSavedSnapshot(makeSnapshot(nextEnabled, nextFallback));
      setFallbackAutoSwitchedNotice(null);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to load template settings',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void fetchTemplates();
  }, [fetchTemplates]);

  const enabledTemplates = React.useMemo(
    () => templates.filter((t) => enabledIds.has(t.id)),
    [templates, enabledIds]
  );

  const filteredTemplates = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
    );
  }, [templates, search]);

  const fallbackTemplateName = React.useMemo(
    () => templates.find((t) => t.id === fallbackId)?.name || fallbackId,
    [templates, fallbackId]
  );

  const affectedProfilesCount = React.useMemo(
    () =>
      templates.reduce(
        (sum, t) => (!enabledIds.has(t.id) ? sum + (t.activeProfilesCount || 0) : sum),
        0
      ),
    [templates, enabledIds]
  );

  const isDirty = React.useMemo(
    () => savedSnapshot !== '' && makeSnapshot(enabledIds, fallbackId) !== savedSnapshot,
    [enabledIds, fallbackId, savedSnapshot]
  );

  const handleToggle = (template: AdminTemplateItem) => {
    setBanner(null);
    setFallbackAutoSwitchedNotice(null);

    setEnabledIds((prev) => {
      const next = new Set(prev);
      if (next.has(template.id)) {
        if (next.size <= 1) {
          return prev; // Keep at least 1 template enabled
        }
        next.delete(template.id);
        if (fallbackId === template.id) {
          const replacement = templates.find((t) => next.has(t.id));
          if (replacement) {
            setFallbackId(replacement.id);
            setFallbackAutoSwitchedNotice(
              `"${template.name}" was your fallback template, so fallback was switched to "${replacement.name}". You can change it above before saving.`
            );
          }
        }
      } else {
        next.add(template.id);
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    setBanner(null);
    setFallbackAutoSwitchedNotice(null);
    setEnabledIds(new Set(templates.map((t) => t.id)));
  };

  const handleSave = async () => {
    if (enabledIds.size === 0) {
      setBanner({ type: 'error', message: 'At least one template must remain enabled.' });
      return;
    }
    if (!enabledIds.has(fallbackId)) {
      setBanner({ type: 'error', message: 'Fallback template must be enabled.' });
      return;
    }

    setSaving(true);
    setBanner(null);
    try {
      const orderedIds = templates.filter((t) => enabledIds.has(t.id)).map((t) => t.id);
      const res = await fetch('/api/admin/templates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabledTemplateIds: orderedIds,
          fallbackTemplateId: fallbackId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to save template settings');
      }

      const savedIds = new Set<string>(data?.config?.enabledTemplateIds || orderedIds);
      const savedFb = data?.config?.fallbackTemplateId || fallbackId;
      setEnabledIds(savedIds);
      setFallbackId(savedFb);
      setSavedSnapshot(makeSnapshot(savedIds, savedFb));
      setUpdatedMeta({
        by: data?.config?.updatedBy ?? updatedMeta.by,
        at: data?.config?.updatedAt ?? new Date().toISOString(),
      });
      setFallbackAutoSwitchedNotice(null);

      const affected = typeof data?.affectedProfilesCount === 'number' ? data.affectedProfilesCount : affectedProfilesCount;
      setBanner({
        type: 'success',
        message:
          affected > 0
            ? `Saved! ${savedIds.size} of ${templates.length} templates enabled. ${affected} existing subdomain(s) on disabled templates will now render with "${fallbackTemplateName}".`
            : `Saved! ${savedIds.size} of ${templates.length} templates enabled. No existing subdomains are affected.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save template settings',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box className="space-y-6">
      {/* Header */}
      <MotionBox variant="fade">
        <Flex between className="items-center flex-wrap gap-4">
          <Box>
            <Flex align="center" gap={2}>
              <Palette className="h-6 w-6 text-primary" />
              <Text size="2xl" weight="bold" color="foreground">
                Magic Link Templates
              </Text>
              <SectionGuide
                title="Template Visibility & Fallback"
                description="Control which One Magic Link (subdomain) templates are visible in the creator dashboard and public /templates gallery. Existing users on a disabled template automatically render with your chosen fallback template without losing their original choice."
                example="Uncheck 'The Rebellion', set Fallback to 'The Vision', and click Save."
              />
            </Flex>
            <Text size="sm" color="muted">
              Choose which subdomain templates are visible to users and set a fallback for disabled themes
            </Text>
          </Box>
          <Flex align="center" gap={2}>
            <Button variant="outline" size="sm" onClick={fetchTemplates} disabled={loading || saving} className="h-9 w-9 p-0" title="Refresh templates" aria-label="Refresh templates">
              <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
            </Button>
            <Button
              size="sm"
              onClick={handleSave}
              disabled={loading || saving || !isDirty}
            >
              {saving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Save Changes
            </Button>
          </Flex>
        </Flex>
      </MotionBox>

      {/* Status Banner */}
      {banner && (
        <div
          role="status"
          className={cn(
            'rounded-lg border px-4 py-3 text-sm flex items-start gap-2.5',
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          )}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
          )}
          <span>{banner.message}</span>
        </div>
      )}

      {fallbackAutoSwitchedNotice && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-4 py-3 text-sm flex items-start gap-2.5"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{fallbackAutoSwitchedNotice}</span>
        </div>
      )}

      {loading ? (
        <Card>
          <CardContent className="py-16">
            <Flex centerX centerY className="gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <Text size="sm" color="muted">Loading template settings…</Text>
            </Flex>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Fallback Template & Live Impact Card */}
          <MotionBox variant="fade" delay={0.04}>
            <Card>
              <CardHeader>
                <Flex between className="items-start flex-wrap gap-4">
                  <div>
                    <CardTitle className="text-base">Fallback Template</CardTitle>
                    <CardDescription>
                      Existing subdomains using any unchecked template will automatically display using this theme.
                      This is non-destructive — re-enabling a template restores those users&apos; original theme immediately.
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className="gap-1.5 shrink-0">
                    <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                    {enabledIds.size} of {templates.length} enabled
                  </Badge>
                </Flex>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-end gap-4">
                  <div className="w-full sm:w-80 space-y-1.5">
                    <Label htmlFor="fallback-template-select">Select Fallback Template</Label>
                    <Select
                      value={fallbackId}
                      onValueChange={(value) => {
                        setFallbackId(value);
                        setFallbackAutoSwitchedNotice(null);
                        setBanner(null);
                      }}
                    >
                      <SelectTrigger id="fallback-template-select">
                        <SelectValue placeholder="Choose a fallback template" />
                      </SelectTrigger>
                      <SelectContent>
                        {enabledTemplates.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="rounded-lg border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground flex-1">
                    {affectedProfilesCount > 0 ? (
                      <span>
                        <strong className="text-foreground">{affectedProfilesCount}</strong> existing subdomain
                        {affectedProfilesCount === 1 ? '' : 's'} using disabled templates will render with{' '}
                        <strong className="text-foreground">{fallbackTemplateName}</strong>.
                      </span>
                    ) : (
                      <span>No existing subdomains are currently affected by disabled templates.</span>
                    )}
                  </div>
                </div>

                {(updatedMeta.by || updatedMeta.at) && (
                  <Text size="xs" color="muted">
                    Last updated
                    {updatedMeta.by ? ` by ${updatedMeta.by}` : ''}
                    {updatedMeta.at ? ` on ${new Date(updatedMeta.at).toLocaleString()}` : ''}
                  </Text>
                )}
              </CardContent>
            </Card>
          </MotionBox>

          {/* Template Checkboxes Card */}
          <MotionBox variant="fade" delay={0.08}>
            <Card>
              <CardHeader>
                <Flex between className="items-center flex-wrap gap-3">
                  <div>
                    <CardTitle className="text-base">Visible Templates</CardTitle>
                    <CardDescription>
                      Uncheck any template to hide it everywhere in the main UI and public gallery.
                    </CardDescription>
                  </div>
                  <Flex align="center" gap={2} className="flex-wrap">
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <Input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search templates…"
                        className="pl-8 h-9 w-48 text-xs"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleSelectAll}
                      disabled={enabledIds.size === templates.length}
                    >
                      Select All
                    </Button>
                  </Flex>
                </Flex>
              </CardHeader>
              <CardContent className="space-y-5">
                {filteredTemplates.length === 0 ? (
                  <Text size="sm" color="muted" className="py-8 text-center">
                    No templates match &ldquo;{search}&rdquo;.
                  </Text>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {filteredTemplates.map((template) => {
                      const isChecked = enabledIds.has(template.id);
                      const isLastEnabled = isChecked && enabledIds.size <= 1;
                      const isFallback = fallbackId === template.id;
                      const checkboxId = `template-toggle-${template.id}`;

                      return (
                        <label
                          key={template.id}
                          htmlFor={checkboxId}
                          className={cn(
                            'flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 transition-colors select-none',
                            isChecked
                              ? 'border-border bg-card hover:bg-accent/40'
                              : 'border-dashed border-border/70 bg-muted/30 opacity-75 hover:opacity-100',
                            isLastEnabled ? 'cursor-not-allowed' : 'cursor-pointer'
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Checkbox
                              id={checkboxId}
                              checked={isChecked}
                              disabled={isLastEnabled}
                              onCheckedChange={() => handleToggle(template)}
                            />
                            <span className="text-sm font-medium text-foreground truncate">
                              {template.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isFallback && (
                              <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                                Fallback
                              </Badge>
                            )}
                            {template.activeProfilesCount > 0 && (
                              <Badge
                                variant={isChecked ? 'outline' : 'destructive'}
                                className="text-[10px] px-1.5 py-0 font-normal"
                              >
                                {template.activeProfilesCount}{' '}
                                {template.activeProfilesCount === 1 ? 'user' : 'users'}
                              </Badge>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}

                <Flex between className="items-center pt-3 border-t flex-wrap gap-3">
                  <Text size="xs" color="muted">
                    {isDirty
                      ? 'You have unsaved changes. Click Save Changes to apply them across Unool.'
                      : 'All changes saved.'}
                  </Text>
                  <Button onClick={handleSave} disabled={saving || !isDirty}>
                    {saving ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="mr-2 h-4 w-4" />
                    )}
                    Save Changes
                  </Button>
                </Flex>
              </CardContent>
            </Card>
          </MotionBox>
        </>
      )}
    </Box>
  );
}
