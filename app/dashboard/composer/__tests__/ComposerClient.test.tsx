import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { ComposerClient } from '../ComposerClient';
import { clearAllClientCaches } from '@/lib/utils/clientCache';

// Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => ({
    get: vi.fn().mockReturnValue(null),
  }),
}));

// Mock user context & feature flags
vi.mock('@/lib/hooks/use-user-context', () => ({
  useUserContext: () => ({
    user: { id: 'u1', fullName: 'Chetna', avatarUrl: '' },
    profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
  }),
}));

vi.mock('@/lib/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { automationEnabled: true },
    loading: false,
  }),
}));

describe('ComposerClient platform connection filtering', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllClientCaches();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('renders "No connected platforms yet" when user has 0 connected platforms', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ connections: {} }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getByText(/No connected (platforms|accounts) yet/i)).toBeDefined();
    });

    // None of the 8 fixed platforms should be shown to select
    expect(screen.queryByText('Threads')).toBeNull();
    expect(screen.queryByText('Bluesky')).toBeNull();
    expect(screen.queryByText('Kick')).toBeNull();
    expect(screen.queryByText('Dribbble')).toBeNull();
  });

  it('renders only connected platforms when user has connected platforms', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            connections: {
              linkedin: { platform: 'linkedin', status: 'connected' },
              instagram: { platform: 'instagram', status: 'connected' },
            },
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getAllByText('LinkedIn').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Instagram').length).toBeGreaterThan(0);
    });

    // Other unconnected platforms must NOT be shown
    expect(screen.queryByText('Threads')).toBeNull();
    expect(screen.queryByText('Bluesky')).toBeNull();
    expect(screen.queryByText('Telegram')).toBeNull();
    expect(screen.queryByText('Kick')).toBeNull();
    expect(screen.queryByText('Dribbble')).toBeNull();
    expect(screen.queryByText('YouTube')).toBeNull();
  });

  it('renders a single CTA in AI Composer disabled until an account is selected', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-fb', platform: 'facebook', username: 'fbuser', status: 'connected' },
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: 'p1',
            name: 'Chetna',
            headline: 'Professional',
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getAllByText('Facebook').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Instagram').length).toBeGreaterThan(0);
    });

    expect(screen.queryByRole('button', { name: /Draft All/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Draft Selected/i })).toBeNull();

    const textarea = screen.getByPlaceholderText(/Just launched v2/i);
    fireEvent.change(textarea, { target: { value: 'Conducting a sports event in Vizag on Nov 25!' } });

    const draftBtn = screen.getByRole('button', { name: /Draft Posts/i });
    expect((draftBtn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Select at least one account above')).toBeDefined();
  });

  it('enables Draft for 1 Account with flat profile payload and adapts only the selected account', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-fb', platform: 'facebook', username: 'fbuser', status: 'connected' },
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            id: 'p1',
            name: 'Chetna',
            headline: 'Professional',
          }),
        });
      }
      if (url.includes('/api/composer/adapt')) {
        return Promise.resolve({
          ok: true,
          text: async () =>
            JSON.stringify({
              postId: 'post-123',
              variants: {
                instagram: {
                  content: 'IG adapted post',
                  characterCount: 15,
                  hashtags: ['#paris'],
                },
              },
              targetVariants: [
                {
                  platform: 'instagram',
                  platformConnectionId: 'conn-ig',
                  content: 'IG adapted post',
                  characterCount: 15,
                  hashtags: ['#paris'],
                },
              ],
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });
    global.fetch = fetchMock;

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getByText('@iguser')).toBeDefined();
    });

    fireEvent.click(screen.getByText('@iguser'));

    const textarea = screen.getByPlaceholderText(/Just launched v2/i);
    fireEvent.change(textarea, { target: { value: 'Conducting a sports event in Vizag on Nov 25!' } });

    const draftBtn = screen.getByRole('button', { name: /Draft for 1 Account/i });
    await waitFor(() => {
      expect((draftBtn as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(draftBtn);

    await waitFor(() => {
      const adaptCall = fetchMock.mock.calls.find(([url]) =>
        typeof url === 'string' && url.includes('/api/composer/adapt')
      );
      expect(adaptCall).toBeDefined();
      const body = JSON.parse(adaptCall![1].body as string);
      expect(body.selectedPlatforms).toEqual(['instagram']);
      expect(body.selectedTargets).toEqual([
        { platform: 'instagram', platformConnectionId: 'conn-ig' },
      ]);
    });
  });

  it('updates CTA to Draft for 2 Accounts when Select all is clicked', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-fb', platform: 'facebook', username: 'fbuser', status: 'connected' },
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Select all/i })).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Select all/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Draft for 2 Accounts/i })).toBeDefined();
    });
  });

  it('auto-selects the account when only 1 account is connected', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Draft for 1 Account/i })).toBeDefined();
    });

    const textarea = screen.getByPlaceholderText(/Just launched v2/i);
    fireEvent.change(textarea, { target: { value: 'Hello Instagram!' } });

    const draftBtn = screen.getByRole('button', { name: /Draft for 1 Account/i });
    await waitFor(() => {
      expect((draftBtn as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('renders a single Publish CTA in Quick Broadcast mode with no Selected/All split', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-fb', platform: 'facebook', username: 'fbuser', status: 'connected' },
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getAllByText('@iguser').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /Quick Broadcast/i }));

    expect(screen.queryByRole('button', { name: /Publish to All/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Publish to Selected/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^Publish$/i })).toBeDefined();
    expect((screen.getByRole('button', { name: /^Publish$/i }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByText('@iguser'));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Publish to 1 Account/i })).toBeDefined();
    });
  });

  it('opens the bespoke inline Schedule Broadcast calendar with no native datetime-local input', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getAllByText('@iguser').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /Quick Broadcast/i }));

    const quickTextarea = screen.getByPlaceholderText(/What do you want to share/i);
    fireEvent.change(quickTextarea, { target: { value: 'Hello future post!' } });

    const scheduleBtn = screen.getByRole('button', { name: /^Schedule$/i });
    await waitFor(() => {
      expect((scheduleBtn as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(scheduleBtn);

    await waitFor(() => {
      expect(screen.getByText('Schedule Broadcast')).toBeDefined();
      expect(screen.getByTestId('schedule-datetime-picker')).toBeDefined();
    });

    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
    // Single selected account should NOT display multi-platform Publishing Strategy
    expect(screen.queryByText('Publishing Strategy')).toBeNull();
    expect(screen.queryByText('Cascading')).toBeNull();
    expect(screen.queryByText('Simultaneous')).toBeNull();
  });

  it('shows Publishing Strategy in Schedule Broadcast when 2 or more accounts are selected', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/platform/connections')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            accounts: [
              { id: 'conn-fb', platform: 'facebook', username: 'fbuser', status: 'connected' },
              { id: 'conn-ig', platform: 'instagram', username: 'iguser', status: 'connected' },
            ],
          }),
        });
      }
      if (url.includes('/api/profile')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            profile: { id: 'p1', name: 'Chetna', headline: 'Professional' },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
      });
    });

    render(<ComposerClient userId="u1" workspaceId="w1" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Select all/i })).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /Select all/i }));
    fireEvent.click(screen.getByRole('button', { name: /Quick Broadcast/i }));

    const quickTextarea = screen.getByPlaceholderText(/What do you want to share/i);
    fireEvent.change(quickTextarea, { target: { value: 'Hello multi-platform!' } });

    const scheduleBtn = screen.getByRole('button', { name: /^Schedule$/i });
    await waitFor(() => {
      expect((scheduleBtn as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(scheduleBtn);

    await waitFor(() => {
      expect(screen.getByText('Schedule Broadcast')).toBeDefined();
      expect(screen.getByText('Publishing Strategy')).toBeDefined();
      expect(screen.getByText('Cascading')).toBeDefined();
      expect(screen.getByText('Simultaneous')).toBeDefined();
    });
  });
});
