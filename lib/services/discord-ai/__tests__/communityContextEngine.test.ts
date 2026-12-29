import { describe, it, expect } from 'vitest';
import { resolveEffectiveCommunityName } from '../communityContextEngine';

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
