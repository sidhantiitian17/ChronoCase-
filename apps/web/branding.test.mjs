import assert from 'node:assert/strict';
import test from 'node:test';
import { branding, brandingFor, brandingVariables } from './app/branding.mjs';

test('tenant branding changes the visual identity, without mutating the signed-out default', () => {
  const appearance = brandingFor({ branding: { productName: 'North Desk', logoUrl: '/brand/north.svg',
    primaryColor: '#1F4E79', accentColor: '#E07A1F' } });
  assert.equal(appearance.name, 'North Desk');
  assert.equal(appearance.mark, 'ND');
  assert.equal(appearance.logo, '/brand/north.svg');
  const css = brandingVariables(appearance);
  assert.equal(css['--brand-nav'], '#1F4E79');
  assert.equal(css['--brand-accent'], '#E07A1F');
  assert.notEqual(css['--brand-accent-ink'].toLowerCase(), '#e07a1f');
  assert.equal(brandingFor(undefined), branding);
});
test('rejects off-origin logo URLs, CSS expressions and whitespace-only names', () => {
  const appearance=brandingFor({ branding: { productName:'  ', logoUrl:'https://cdn.example.invalid/logo.svg',
    primaryColor:'url(https://example.invalid/)', accentColor:'#000' } });
  assert.equal(appearance.name, branding.name);
  assert.equal(appearance.logo, branding.logo);
  assert.equal(appearance.masthead, branding.masthead);
  assert.equal(appearance.accent, branding.accent);
});
