'use client';

import React, { useCallback, useEffect, useId, useState } from 'react';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import { UnoolSelect } from '@/components/ui/unool-select';

export interface PinterestPinOptionsState {
  boardId: string;
  title: string;
  link: string;
  altText: string;
}

export const DEFAULT_PINTEREST_PIN_OPTIONS: PinterestPinOptionsState = {
  boardId: '',
  title: '',
  link: '',
  altText: '',
};

interface BoardOption {
  id: string;
  name: string;
  privacy?: 'PUBLIC' | 'PROTECTED' | 'SECRET';
  pinCount?: number;
}

interface PinterestPinOptionsCardProps {
  workspaceId: string;
  connectionId?: string;
  value: PinterestPinOptionsState;
  onChange: (next: PinterestPinOptionsState) => void;
}

export function PinterestPinOptionsCard({
  workspaceId,
  connectionId,
  value,
  onChange,
}: PinterestPinOptionsCardProps) {
  const uid = useId();
  const [boards, setBoards] = useState<BoardOption[]>([]);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [boardsError, setBoardsError] = useState<string | null>(null);

  const [showCreateBoard, setShowCreateBoard] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardDescription, setNewBoardDescription] = useState('');
  const [newBoardPrivacy, setNewBoardPrivacy] = useState<'PUBLIC' | 'SECRET'>('PUBLIC');
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [createBoardError, setCreateBoardError] = useState<string | null>(null);

  const fetchBoards = useCallback(async () => {
    if (!workspaceId) return;
    setLoadingBoards(true);
    setBoardsError(null);
    try {
      const params = new URLSearchParams({ workspaceId });
      if (connectionId) params.set('connectionId', connectionId);
      const res = await fetch(`/api/pinterest/boards?${params.toString()}`, {
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data?.code === 'TOKEN_EXPIRED') {
          setBoardsError('Pinterest session expired. Please reconnect your account in Channels.');
        } else {
          setBoardsError(data?.error || 'Could not load Pinterest boards.');
        }
        return;
      }
      const fetched: BoardOption[] = Array.isArray(data.boards) ? data.boards : [];
      setBoards(fetched);
      if (fetched.length > 0 && !value.boardId) {
        onChange({ ...value, boardId: fetched[0].id });
      }
    } catch {
      setBoardsError('Could not load Pinterest boards.');
    } finally {
      setLoadingBoards(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, connectionId]);

  useEffect(() => {
    fetchBoards();
  }, [fetchBoards]);

  const handleCreateBoard = async () => {
    const trimmedName = newBoardName.trim();
    if (!trimmedName) {
      setCreateBoardError('Enter a board name.');
      return;
    }

    setCreatingBoard(true);
    setCreateBoardError(null);
    try {
      const res = await fetch('/api/pinterest/boards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          workspaceId,
          connectionId: connectionId || undefined,
          name: trimmedName,
          description: newBoardDescription.trim() || undefined,
          privacy: newBoardPrivacy,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCreateBoardError(data?.error || 'Failed to create board.');
        return;
      }

      const created: BoardOption = data.board;
      if (created?.id) {
        setBoards((prev) => [created, ...prev.filter((b) => b.id !== created.id)]);
        onChange({ ...value, boardId: created.id });
      }
      setNewBoardName('');
      setNewBoardDescription('');
      setNewBoardPrivacy('PUBLIC');
      setShowCreateBoard(false);
    } catch {
      setCreateBoardError('Failed to create board.');
    } finally {
      setCreatingBoard(false);
    }
  };

  return (
    <div className="rounded-xl border border-[#E4D9C8] bg-[#FAF7F2]/80 p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-[#3D2B1F]">
            Pinterest Pin Options
          </div>
          <p className="text-[11px] text-[#6E5A48] mt-0.5">
            Choose a target board and optional Pin title, destination link, and alt text.
          </p>
        </div>
        <button
          type="button"
          onClick={() => fetchBoards()}
          disabled={loadingBoards}
          className="inline-flex items-center gap-1 rounded-lg border border-[#DDD2C0] bg-white px-2 py-1 text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F3ECE2] disabled:opacity-50 cursor-pointer"
          title="Refresh Pinterest boards"
        >
          {loadingBoards ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          <span>Refresh</span>
        </button>
      </div>

      <div className="space-y-2.5 pt-2 border-t border-[#E8E0D4]">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={`${uid}-board`} className="block text-[11px] font-semibold text-[#6E5A48]">
              Target Board
            </label>
            <button
              type="button"
              onClick={() => {
                setShowCreateBoard((prev) => !prev);
                setCreateBoardError(null);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#BD081C] hover:underline cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              <span>{showCreateBoard ? 'Cancel' : 'New Board'}</span>
            </button>
          </div>

          <UnoolSelect
            id={`${uid}-board`}
            value={value.boardId}
            onValueChange={(next) => onChange({ ...value, boardId: next })}
            disabled={loadingBoards && boards.length === 0}
            size="sm"
            searchPlaceholder="Filter boards…"
            options={[
              {
                value: '',
                label: loadingBoards
                  ? 'Loading boards…'
                  : boards.length === 0
                    ? 'Auto-select or create "Unool" board'
                    : 'Select a board',
              },
              ...boards.map((board) => ({
                value: board.id,
                label: board.name,
                description: board.privacy === 'SECRET' ? 'Secret board' : 'Public board',
                badge: typeof board.pinCount === 'number' ? `${board.pinCount} pins` : undefined,
              })),
            ]}
          />

          {boardsError && (
            <p className="mt-1 text-[11px] text-[#BD081C]">{boardsError}</p>
          )}
        </div>

        {showCreateBoard && (
          <div className="rounded-lg border border-[#DDD2C0] bg-white p-2.5 space-y-2">
            <input
              type="text"
              maxLength={50}
              value={newBoardName}
              onChange={(e) => setNewBoardName(e.target.value)}
              placeholder="Board name (max 50 chars)"
              aria-label="New Pinterest board name"
              className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#3D2B1F]"
            />
            <input
              type="text"
              maxLength={500}
              value={newBoardDescription}
              onChange={(e) => setNewBoardDescription(e.target.value)}
              placeholder="Optional description"
              aria-label="New Pinterest board description"
              className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#3D2B1F]"
            />
            <div className="flex items-center justify-between gap-2">
              <UnoolSelect
                value={newBoardPrivacy}
                onValueChange={(next) => setNewBoardPrivacy(next === 'SECRET' ? 'SECRET' : 'PUBLIC')}
                aria-label="New Pinterest board privacy"
                size="sm"
                searchable={false}
                className="w-32"
                options={[
                  { value: 'PUBLIC', label: 'Public' },
                  { value: 'SECRET', label: 'Secret' },
                ]}
              />
              <button
                type="button"
                onClick={handleCreateBoard}
                disabled={creatingBoard}
                className="inline-flex items-center gap-1 rounded-lg bg-[#BD081C] px-3 py-1 text-xs font-semibold text-white hover:bg-[#9E0717] disabled:opacity-60 cursor-pointer"
              >
                {creatingBoard && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>Create Board</span>
              </button>
            </div>
            {createBoardError && (
              <p className="text-[11px] text-[#BD081C]">{createBoardError}</p>
            )}
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={`${uid}-title`} className="block text-[11px] font-semibold text-[#6E5A48]">
              Pin Title (optional)
            </label>
            <span className="text-[10px] text-[#8E7A68]">{value.title.length}/100</span>
          </div>
          <input
            id={`${uid}-title`}
            type="text"
            maxLength={100}
            value={value.title}
            onChange={(e) => onChange({ ...value, title: e.target.value })}
            placeholder="Defaults to the first line of your post"
            className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#3D2B1F]"
          />
        </div>

        <div>
          <label htmlFor={`${uid}-link`} className="block text-[11px] font-semibold text-[#6E5A48] mb-1">
            Destination Link (optional)
          </label>
          <input
            id={`${uid}-link`}
            type="url"
            value={value.link}
            onChange={(e) => onChange({ ...value, link: e.target.value })}
            placeholder="https://unool.co/your-page"
            className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#3D2B1F]"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={`${uid}-alt`} className="block text-[11px] font-semibold text-[#6E5A48]">
              Alt Text (optional)
            </label>
            <span className="text-[10px] text-[#8E7A68]">{value.altText.length}/500</span>
          </div>
          <input
            id={`${uid}-alt`}
            type="text"
            maxLength={500}
            value={value.altText}
            onChange={(e) => onChange({ ...value, altText: e.target.value })}
            placeholder="Describe the image or video for accessibility & search"
            className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#3D2B1F]"
          />
        </div>
      </div>
    </div>
  );
}
