import { describe, it, expect } from 'vitest';
import { ContentGuard } from '../ContentGuard';

describe('ContentGuard', () => {
  describe('validateInput', () => {
    it('allows a ~700-character hackathon draft with emojis, markdown, and hashtags', () => {
      const draft = [
        '💡 **48 hours. Countless ideas. One mission: Build Something That Matters!**',
        '',
        'Hackathons bring together creativity, technology, and problem-solving in an environment where ideas turn into working prototypes overnight. Whether you are designing your first interface, wiring up APIs, or pitching a bold concept to judges, the energy in the room pushes everyone to think differently.',
        '',
        "It's not just about writing code or building a product. It's about collaboration, experimentation, learning from failures, and creating something valuable under pressure.",
        '',
        'The best part? Every challenge is an opportunity to innovate. 🚀',
        '',
        '#Hackathon #Innovation #TechCommunity #ProblemSolving #BuildInPublic #Technology',
      ].join('\n');

      expect(draft.length).toBeGreaterThan(600);
      expect(draft.length).toBeLessThan(800);

      const result = ContentGuard.validateInput(draft, { route: 'composer/adapt' });
      expect(result.safe).toBe(true);
    });

    it('allows a long ~2,500-character multi-paragraph English draft', () => {
      const paragraphs = [
        'Shipping a reliable developer product starts with listening closely to the people who use it every day. When we reviewed our support notes from the last quarter, a clear pattern stood out: teams did not struggle with missing features as much as they struggled with unpredictable workflows during busy release weeks.',
        'So we spent two sprints simplifying the core path from idea to launch. First, we removed redundant confirmation screens that slowed down routine updates. Next, we consolidated error logs into a single timeline where engineers could inspect payloads, timestamps, and retry outcomes without switching tabs.',
        'The biggest surprise came from our documentation audit. Almost half of our incoming questions traced back to three outdated examples that still showed legacy defaults. Rewriting those guides with realistic scenarios cut onboarding friction immediately and gave new users a smoother first afternoon.',
        'Performance work followed the same principle of targeting real bottlenecks rather than chasing vanity benchmarks. Profiling live requests uncovered an oversized batch query that failed silently once workspaces grew past a few hundred records. Splitting those lookups into bounded chunks restored accurate dashboards across the board.',
        'Along the way, we learned that small, steady improvements compound faster than sweeping rewrites. Every fix shipped with focused regression tests, concise changelogs, and measurable rollout criteria so nothing slipped quietly back into production.',
        'If you are maintaining a growing platform right now, pick one rough edge your users mention twice and smooth it out this week. Clear defaults, honest feedback messages, and predictable behavior earn far more trust than another splashy announcement.',
        'We will keep sharing notes from the trenches as we refine the next set of creator tools, including better draft previews, cleaner analytics breakdowns, and faster feedback loops across social channels. Drop a reply with the workflow snag that slows your team down the most.',
      ];
      const draft = paragraphs.join('\n\n');

      expect(draft.length).toBeGreaterThan(2000);
      expect(draft.length).toBeLessThan(3000);

      const result = ContentGuard.validateInput(draft, { route: 'composer/adapt' });
      expect(result.safe).toBe(true);
    });

    it('allows a normal short draft', () => {
      const draft = 'Sharing three quick lessons from launching our beta.';
      expect(draft.length).toBeGreaterThanOrEqual(15);

      const result = ContentGuard.validateInput(draft);
      expect(result.safe).toBe(true);
    });

    it('blocks low-entropy repetitive character spam', () => {
      const spamSamples = [
        'abababab abababab abababab abababab',
        'abcd abcd abcd abcd abcd abcd',
        'abcde abcde abcde abcde abcde',
      ];

      for (const sample of spamSamples) {
        const result = ContentGuard.validateInput(sample);
        expect(result.safe).toBe(false);
        if (!result.safe) {
          expect(result.violation.code).toBe('LOW_ENTROPY_CONTENT');
        }
      }
    });

    it('blocks short repetitive 6-character patterns under 100 non-whitespace chars', () => {
      const sample = Array(11).fill('abcdef').join(' ');
      const strippedLen = Array.from(sample.replace(/\s/g, '')).length;
      expect(strippedLen).toBe(66);

      const result = ContentGuard.validateInput(sample);
      expect(result.safe).toBe(false);
      if (!result.safe) {
        expect(result.violation.code).toBe('LOW_ENTROPY_CONTENT');
      }
    });

    it('blocks repetitive word loop spam', () => {
      const sample = Array(20).fill('hello world').join(' ');
      const result = ContentGuard.validateInput(sample);
      expect(result.safe).toBe(false);
      if (!result.safe) {
        expect(result.violation.code).toBe('REPETITIVE_WORD_INPUT');
      }
    });
  });

  describe('calculateEntropy', () => {
    it('returns expected Shannon entropy for ASCII and emoji strings', () => {
      expect(ContentGuard.calculateEntropy('abababab')).toBeCloseTo(1, 5);
      expect(ContentGuard.calculateEntropy('🚀💡🚀💡')).toBeCloseTo(1, 5);
    });
  });
});
