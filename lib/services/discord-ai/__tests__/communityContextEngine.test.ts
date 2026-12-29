import { describe, it, expect, vi } from 'vitest';
import {
  computeLexicalScore,
  fetchPublicKnowledgeUrl,
  resolveEffectiveCommunityName,
  tokenizeForSearch,
} from '../communityContextEngine';

describe('resolveEffectiveCommunityName', () => {
  it('falls back to currentGuildName when savedCommunityName is blank', () => {
    expect(
      resolveEffectiveCommunityName({
        savedCommunityName: '   ',
        savedGuildName: null,
        currentGuildName: "Usha's server",
      })
    ).toEqual({ communityName: "Usha's server", healed: true });
  });

  it('heals when the Discord server was renamed and savedCommunityName still matched old guild_name', () => {
    expect(
      resolveEffectiveCommunityName({
        savedCommunityName: "Twiha's server",
        savedGuildName: "Twiha's server",
        currentGuildName: "Usha's server",
      })
    ).toEqual({ communityName: "Usha's server", healed: true });
  });

  it('heals stale cross-guild name matching another connected server in the same workspace', () => {
    expect(
      resolveEffectiveCommunityName({
        savedCommunityName: "Twiha's server",
        savedGuildName: "Usha's server",
        currentGuildName: "Usha's server",
        otherGuildNames: ["Twiha's server"],
      })
    ).toEqual({ communityName: "Usha's server", healed: true });
  });

  it('preserves a custom user-entered community name untouched', () => {
    expect(
      resolveEffectiveCommunityName({
        savedCommunityName: 'Usha Creator Club',
        savedGuildName: "Usha's server",
        currentGuildName: "Usha's server",
        otherGuildNames: ["Twiha's server"],
      })
    ).toEqual({ communityName: 'Usha Creator Club', healed: false });
  });
});

describe('fetchPublicKnowledgeUrl', () => {
  it('uses redirect: manual, validates each hop, and follows valid public 301 redirects', async () => {
    const validateUrl = vi.fn().mockResolvedValue({ allowed: true });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { location: 'https://www.pixenox.com/' },
        })
      )
      .mockResolvedValueOnce(
        new Response('<html><body><h1>Pixenox</h1></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      );

    const result = await fetchPublicKnowledgeUrl('https://pixenox.com', {
      validateUrl,
      fetchFn,
    });

    expect(result.finalUrl).toBe('https://www.pixenox.com/');
    expect(result.contentType).toContain('text/html');
    expect(result.rawBody).toContain('Pixenox');
    expect(validateUrl).toHaveBeenNthCalledWith(1, 'https://pixenox.com');
    expect(validateUrl).toHaveBeenNthCalledWith(2, 'https://www.pixenox.com/');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0][1].redirect).toBe('manual');
    expect(fetchFn.mock.calls[1][1].redirect).toBe('manual');
  });

  it('blocks SSRF redirect targets before issuing the second fetch', async () => {
    const validateUrl = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce({ allowed: false, reason: 'private IP' });
    const fetchFn = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    );

    await expect(
      fetchPublicKnowledgeUrl('https://pixenox.com', { validateUrl, fetchFn })
    ).rejects.toThrow('Blocked URL (private IP)');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('throws cleanly when redirect hops exceed maxRedirects', async () => {
    const validateUrl = vi.fn().mockResolvedValue({ allowed: true });
    const fetchFn = vi.fn().mockImplementation(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://pixenox.com/loop' },
      })
    );

    await expect(
      fetchPublicKnowledgeUrl('https://pixenox.com', {
        maxRedirects: 2,
        validateUrl,
        fetchFn,
      })
    ).rejects.toThrow('Too many redirects while fetching URL');
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});

describe('knowledge lexical scoring', () => {
  it('scores natural company/services questions against indexed Pixenox homepage chunk >= 0.55 and unrelated queries at 0', () => {
    const doc =
      'company website Pixenox AI Engineering Company Engineering Services 01 AI Systems Engineering 02 Enterprise Intelligence Engineering 03 AI Visibility Engineering makers of Engenox and Unool.';

    const servicesScore = computeLexicalScore(
      tokenizeForSearch('what services we are offering'),
      doc
    );
    const companyScore = computeLexicalScore(
      tokenizeForSearch('ccan you tell me the company name?'),
      doc
    );
    const unrelatedScore = computeLexicalScore(
      tokenizeForSearch('baking sourdough bread'),
      doc
    );

    expect(servicesScore).toBeGreaterThanOrEqual(0.55);
    expect(companyScore).toBeGreaterThanOrEqual(0.55);
    expect(unrelatedScore).toBe(0);
  });
});
