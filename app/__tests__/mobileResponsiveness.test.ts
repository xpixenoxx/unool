import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const appRoot = path.resolve(process.cwd(), 'app');

function readAppFile(relPath: string): string {
  return fs.readFileSync(path.join(appRoot, relPath), 'utf8');
}

describe('Mobile responsiveness invariants across public pages', () => {
  it('exports responsive viewport with viewportFit cover in root layout', () => {
    const layout = readAppFile('layout.tsx');
    expect(layout).toMatch(/export const viewport\s*:\s*Viewport\s*=/);
    expect(layout).toMatch(/width:\s*'device-width'/);
    expect(layout).toMatch(/initialScale:\s*1/);
    expect(layout).toMatch(/viewportFit:\s*'cover'/);
  });

  it('uses overflow-x: clip (not hidden) on html and body in globals.css', () => {
    const globals = readAppFile('globals.css');
    expect(globals).toMatch(/html,\s*body\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(globals).not.toMatch(/html,\s*body\s*\{[\s\S]*overflow-x:\s*hidden;/);
  });

  it('prevents hero horizontal overflow and provides mobile nav drawer in homepage.css', () => {
    const css = readAppFile('homepage.css');
    expect(css).toMatch(/\.unool-home-page\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(css).toContain('.unool-home-page .mobile-menu-btn');
    expect(css).toContain('.unool-home-page .mobile-nav-drawer');
    expect(css).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(css).toMatch(/\.unool-home-page \.hero-pill-badge\s*\{[\s\S]*flex-wrap:\s*wrap;[\s\S]*max-width:\s*100%;/);
    expect(css).toMatch(/\.unool-home-page h1\s*\{[\s\S]*font-size:\s*clamp\(36px,/);
    expect(css).toMatch(/\.unool-home-page \.go\s*\{[\s\S]*flex-direction:\s*column;/);
    expect(css).toMatch(/\.unool-home-page \.stats\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
  });

  it('renders mobile menu toggle and responsive 3D sphere sizing in app/page.tsx', () => {
    const page = readAppFile('page.tsx');
    expect(page).toContain('mobile-menu-btn');
    expect(page).toContain('mobile-nav-drawer');
    expect(page).toContain('aria-expanded={mobileNavOpen}');
    expect(page).toContain('const isNarrow = st.clientWidth < 460;');
  });

  it('lowers extreme clamp minimums on pricing.css so headings never blow out mobile screens', () => {
    const pricing = readAppFile('pricing/pricing.css');
    expect(pricing).not.toMatch(/\.pricing-page h1\s*\{[^}]*clamp\((?:[89]\d|\d{3,})px/);
    expect(pricing).not.toMatch(/\.pricing-page \.big\s*\{[^}]*clamp\((?:[89]\d|\d{3,})px/);
    expect(pricing).not.toMatch(/\.pricing-page \.end h2\s*\{[^}]*clamp\((?:[89]\d|\d{3,})px/);
    expect(pricing).toMatch(/@media\s*\(max-width:\s*460px\)\s*\{[\s\S]*\.pricing-page \.rcs\s*\{\s*grid-template-columns:\s*1fr;/);
  });

  it('uses overflow-x: clip and mobile breakpoints across templates, switch-from, signin, and signup CSS', () => {
    expect(readAppFile('templates/templates.css')).toMatch(/\.tg-root\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(readAppFile('templates/templates.css')).toMatch(/@media\s*\(max-width:\s*640px\)/);

    expect(readAppFile('_shared/switch-from.css')).toMatch(/\.sf-root\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(readAppFile('_shared/switch-from.css')).toMatch(/@media\s*\(max-width:\s*640px\)/);

    expect(readAppFile('signin/signin.css')).toMatch(/\.unool-signin-page\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(readAppFile('signin/signin.css')).toMatch(/font-size:\s*16px;/);

    expect(readAppFile('signup/signup.css')).toMatch(/\.unool-signup-page\s*\{[\s\S]*overflow-x:\s*clip;/);
    expect(readAppFile('signup/signup.css')).toMatch(/\.unool-signup-page \.rg\s*\{[\s\S]*flex-wrap:\s*wrap;/);
  });
});
