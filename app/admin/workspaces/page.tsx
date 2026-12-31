'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  MoreVertical,
  Building2,
  Edit,
  Trash2,
  Plus,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { cn } from '@/lib/utils';

import {
  Box,
  Flex,
  Text,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Button,
  Badge,
  Input,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui';
import { SectionGuide } from '@/components/admin/section-guide';
import { useState, useEffect } from 'react';

interface Workspace {
  id: string;
  name: string;
  ownerId?: string | null;
  ownerName?: string | null;
  ownerEmail?: string | null;
  plan: string;
  planStatus: string;
  planExpiresAt: string | null;
  memberCount: number;
  postsThisMonth: number;
  profileCount: number;
  createdAt: string;
  updatedAt: string;
}

interface WorkspaceTableProps {
  workspaces: Workspace[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onSearch: (query: string) => void;
  searchQuery: string;
  loading: boolean;
  onRefresh: () => void;
  onOpenCreate: () => void;
}

function PlanBadge({ plan }: { plan: string }) {
  const colors: Record<string, string> = {
    free: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
    spark: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
    creator: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
    pro: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
    studio: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  };
  const p = (plan || '').toLowerCase();
  const label = (p === 'free' || p === 'spark') ? 'Spark (Free)' : (plan.charAt(0).toUpperCase() + plan.slice(1));
  return (
    <Badge variant="outline" className={colors[p] || 'bg-muted text-muted-foreground'} size="sm">
      {label}
    </Badge>
  );
}

function PlanStatusBadge({ status }: { status: string }) {
  const statusConfig: Record<string, { variant: 'default' | 'success' | 'warning' | 'destructive' | 'outline'; label: string }> = {
    active: { variant: 'success', label: 'Active' },
    trialing: { variant: 'default', label: 'Trial' },
    past_due: { variant: 'warning', label: 'Past Due' },
    cancelled: { variant: 'destructive', label: 'Cancelled' },
    canceled: { variant: 'destructive', label: 'Cancelled' },
    paused: { variant: 'outline', label: 'Paused' },
  };
  const config = statusConfig[status] || { variant: 'outline', label: status };
  return <Badge variant={config.variant} size="sm">{config.label}</Badge>;
}

function WorkspaceTable({
  workspaces,
  total,
  page,
  pageSize,
  totalPages,
  onPageChange,
  loading,
  onRefresh,
  onOpenCreate,
}: WorkspaceTableProps) {
  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to delete workspace "${name}"? This action removes all connected channels, posts, and member associations.`)) return;
    try {
      const res = await fetch(`/api/admin/workspaces/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      onRefresh();
    } catch {
      alert('Failed to delete workspace');
    }
  };

  return (
    <Card variant="default" padding="none">
      <CardHeader className="px-6 py-4 border-b">
        <Flex between className="items-center">
          <Flex align="center" gap={2}>
            <CardTitle>All Workspaces</CardTitle>
            <SectionGuide
              title="Workspaces Table"
              description="Each workspace represents an isolated operational team with its own social channels, scheduling queues, and billing tier. Click the three dots menu to inspect detailed membership, change subscription tiers, or delete the workspace."
              example="Workspace: Growth Agency\nPlan: Pro (Active)\nMembers: 5  |  Posts/Mo: 48  |  Profiles: 6"
            />
          </Flex>
          <Button variant="outline" size="sm" onClick={onOpenCreate}>
            <Plus className="mr-2 h-4 w-4" /> New Workspace
          </Button>
        </Flex>
      </CardHeader>
      <CardContent className="p-0">
        {!loading && !workspaces.length ? (
          <Box className="p-12 text-center">
            <Building2 className="h-12 w-12 mx-auto text-muted-foreground/50 mb-4" />
            <Text weight="medium">No workspaces found</Text>
            <Text size="sm" color="muted" className="mt-1">Get started by creating a workspace</Text>
            <Button variant="outline" size="sm" className="mt-3" onClick={onOpenCreate}>
              Create Workspace
            </Button>
          </Box>
        ) : (
          <Box className="overflow-x-auto">
            <table className="w-full text-sm" role="table">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">User / Workspace</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Plan</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Status</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Members</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Posts/Month</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Profiles</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider">Created</th>
                  <th className="px-6 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {workspaces.map((ws) => (
                  <tr key={ws.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-6 py-4">
                      <Box className="space-y-1">
                        <Flex align="center" gap={2} className="min-w-0">
                          <Text weight="medium" className="truncate max-w-xs text-foreground">
                            {ws.ownerName || ws.ownerEmail || ws.name}
                          </Text>
                          {ws.name && ws.name !== 'My Workspace' && ws.name !== (ws.ownerName || ws.ownerEmail) && (
                            <Badge variant="outline" size="sm" className="text-xs truncate max-w-[130px]">
                              {ws.name}
                            </Badge>
                          )}
                        </Flex>
                        {ws.ownerEmail && (
                          <Text size="xs" color="muted" className="truncate max-w-xs block">
                            {ws.ownerEmail}
                          </Text>
                        )}
                        <Flex align="center" gap={2} className="text-xs text-muted-foreground font-mono">
                          {ws.ownerId ? (
                            <span title={`User ID: ${ws.ownerId}`} className="text-primary/90 font-medium">
                              User: {ws.ownerId.substring(0, 8)}...
                            </span>
                          ) : (
                            <span>User: Unknown</span>
                          )}
                          <span>•</span>
                          <span title={`Workspace ID: ${ws.id}`} className="text-muted-foreground/60">
                            WS: {ws.id.substring(0, 8)}...
                          </span>
                        </Flex>
                      </Box>
                    </td>
                    <td className="px-6 py-4"><PlanBadge plan={ws.plan} /></td>
                    <td className="px-6 py-4"><PlanStatusBadge status={ws.planStatus} /></td>
                    <td className="px-6 py-4"><Badge variant="outline" size="sm">{ws.memberCount}</Badge></td>
                    <td className="px-6 py-4"><Text size="sm">{ws.postsThisMonth}</Text></td>
                    <td className="px-6 py-4"><Text size="sm">{ws.profileCount}</Text></td>
                    <td className="px-6 py-4"><Text size="sm" color="muted">{new Date(ws.createdAt).toLocaleDateString()}</Text></td>
                    <td className="px-6 py-4 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8">
                            <MoreVertical className="h-4 w-4" />
                            <span className="sr-only">Open menu</span>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem asChild>
                            <Link href={`/admin/workspaces/${ws.id}`} prefetch={true}>
                              <Edit className="mr-2 h-4 w-4" /> View Details & Plan
                            </Link>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={() => handleDelete(ws.id, ws.name)}
                          >
                            <Trash2 className="mr-2 h-4 w-4" /> Delete Workspace
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Box>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-6 py-4 border-t">
            <Text size="sm" color="muted">
              Showing {(page - 1) * pageSize + 1} to {Math.min(page * pageSize, total)} of {total} workspaces
            </Text>
            <Flex gap={2}>
              <Button variant="outline" size="sm" disabled={page === 1} onClick={() => onPageChange(page - 1)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button variant="outline" size="sm" disabled={page === totalPages} onClick={() => onPageChange(page + 1)}>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </Flex>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

let cachedWorkspacesData: { data: Workspace[]; total: number } | null = null;

export default function AdminWorkspacesPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>(cachedWorkspacesData?.data || []);
  const [total, setTotal] = useState(cachedWorkspacesData?.total || 0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [searchQuery, setSearchQuery] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(!cachedWorkspacesData);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(cachedWorkspacesData ? new Date() : null);

  // Create Workspace Dialog
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [newWsPlan, setNewWsPlan] = useState('spark');
  const [newWsOwner, setNewWsOwner] = useState('');
  const [creating, setCreating] = useState(false);

  const totalPages = Math.ceil(total / pageSize);

  const fetchWorkspaces = React.useCallback(async (isRefresh = false) => {
    if (!cachedWorkspacesData || isRefresh) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (searchQuery) params.append('search', searchQuery);
      if (planFilter) params.append('plan', planFilter);
      if (statusFilter) params.append('planStatus', statusFilter);
      if (isRefresh) params.append('_t', String(Date.now()));
      const res = await fetch(`/api/admin/workspaces?${params.toString()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to fetch workspaces');
      const data = await res.json();
      setWorkspaces(data.data || []);
      setTotal(data.total || 0);
      if (page === 1 && !searchQuery && !planFilter && !statusFilter) {
        cachedWorkspacesData = { data: data.data || [], total: data.total || 0 };
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
      setLastUpdated(new Date());
    }
  }, [page, pageSize, searchQuery, planFilter, statusFilter]);

  useEffect(() => {
    fetchWorkspaces();
  }, [fetchWorkspaces]);

  // Auto-refresh every 30 seconds to keep data live
  useEffect(() => {
    const interval = setInterval(() => {
      fetchWorkspaces(true);
    }, 30000);
    return () => clearInterval(interval);
  }, [fetchWorkspaces]);

  const handleCreateWorkspace = async () => {
    if (!newWsName.trim()) {
      alert('Workspace name is required');
      return;
    }
    setCreating(true);
    try {
      const res = await fetch('/api/admin/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newWsName.trim(),
          plan: newWsPlan,
          ownerEmail: newWsOwner.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to create workspace');
      }
      setCreateDialogOpen(false);
      setNewWsName('');
      setNewWsOwner('');
      await fetchWorkspaces(true);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to create workspace');
    } finally {
      setCreating(false);
    }
  };

  return (
    <Box className="space-y-6">
      <Flex between className="flex-wrap gap-4 items-center">
        <Box>
          <Flex align="center" gap={2}>
            <Text size="3xl" weight="bold">Workspaces</Text>
            <SectionGuide
              title="Workspaces Management"
              description="A workspace is the root container for scheduled posts, team collaborators, social channels, and subscription billing. Filter by plan or status to identify commercial accounts."
              example="Total Workspaces: 64\nSpark: 48  |  Creator: 10  |  Pro: 5  |  Studio: 1"
            />
          </Flex>
          <Text color="muted">Manage all workspaces, plans, and subscriptions</Text>
        </Box>
        <Flex gap={3} className="items-center flex-wrap">
          <Input
            placeholder="Search by name, email, workspace..."
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
            className="w-60"
          />
          <Select value={planFilter || 'all'} onValueChange={(v) => { setPlanFilter(v === 'all' ? '' : v); setPage(1); }}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="All Plans" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Plans</SelectItem>
              <SelectItem value="spark">Spark (Free)</SelectItem>
              <SelectItem value="creator">Creator</SelectItem>
              <SelectItem value="pro">Pro</SelectItem>
              <SelectItem value="studio">Studio</SelectItem>
            </SelectContent>
          </Select>

          <Select value={statusFilter || 'all'} onValueChange={(v) => { setStatusFilter(v === 'all' ? '' : v); setPage(1); }}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="All Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="trialing">Trialing</SelectItem>
              <SelectItem value="past_due">Past Due</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>

          {lastUpdated && (
            <Flex align="center" gap={1} className="text-xs text-muted-foreground">
              <Clock className="h-3 w-3" />
              <span>{lastUpdated.toLocaleTimeString()}</span>
            </Flex>
          )}
          <Button variant="outline" size="sm" onClick={() => fetchWorkspaces(true)} disabled={loading} className="h-9 w-9 p-0" title="Refresh workspaces" aria-label="Refresh workspaces">
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          </Button>

          <Button onClick={() => setCreateDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> New Workspace
          </Button>
        </Flex>
      </Flex>

      {error && (
        <Card variant="error" padding="md">
          <CardContent className="flex items-center justify-between">
            <Text color="destructive">Error: {error}</Text>
            <Button variant="ghost" size="sm" onClick={() => fetchWorkspaces(true)}>Retry</Button>
          </CardContent>
        </Card>
      )}

      <WorkspaceTable
        workspaces={workspaces}
        total={total}
        page={page}
        pageSize={pageSize}
        totalPages={totalPages}
        onPageChange={setPage}
        onSearch={setSearchQuery}
        searchQuery={searchQuery}
        loading={loading}
        onRefresh={() => fetchWorkspaces(true)}
        onOpenCreate={() => setCreateDialogOpen(true)}
      />

      {/* Create Workspace Dialog */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create New Workspace</DialogTitle>
            <DialogDescription>
              Provision a new workspace and assign an initial plan tier.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="ws-name">Workspace Name *</Label>
              <Input
                id="ws-name"
                placeholder="e.g. Acme Marketing Studio"
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ws-owner">Owner Email (optional)</Label>
              <Input
                id="ws-owner"
                type="email"
                placeholder="Assign existing user as workspace owner"
                value={newWsOwner}
                onChange={(e) => setNewWsOwner(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ws-plan">Initial Plan</Label>
              <Select value={newWsPlan} onValueChange={setNewWsPlan}>
                <SelectTrigger id="ws-plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="spark">Spark (Free)</SelectItem>
                  <SelectItem value="creator">Creator</SelectItem>
                  <SelectItem value="pro">Pro</SelectItem>
                  <SelectItem value="studio">Studio</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleCreateWorkspace} disabled={creating}>
              {creating ? 'Creating...' : 'Create Workspace'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Box>
  );
}
