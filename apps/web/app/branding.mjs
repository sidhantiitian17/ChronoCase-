const safeText = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 45) : fallback);
const safeColour = (value, fallback) => /^#[0-9a-fA-F]{6}$/.test(value ?? '') ? value : fallback;
const safeLogo = value => /^\/[^/][A-Za-z0-9/_.-]*$/.test(value ?? '') ? value : null;
const logoPath = process.env.NEXT_PUBLIC_PRODUCT_LOGO;
export const branding = Object.freeze({
  name: safeText(process.env.NEXT_PUBLIC_PRODUCT_NAME, 'ChronoCase'),
  mark: safeText(process.env.NEXT_PUBLIC_PRODUCT_MARK, 'C').slice(0, 3),
  subtitle: safeText(process.env.NEXT_PUBLIC_PRODUCT_TAGLINE, 'Travel operations desk'),
  logo: safeLogo(logoPath),
  accent: safeColour(process.env.NEXT_PUBLIC_PRODUCT_ACCENT, '#285345'),
  masthead: safeColour(process.env.NEXT_PUBLIC_PRODUCT_NAV, '#234f43'),
});
export const copy = Object.freeze({
  operations: 'Operations queue',
  escalations: 'Escalation queue',
  requester: 'My tickets',
  insights: 'Weekly insights',
  workbenchContext: 'Booking operations',
  cutoffTitle: 'Cutoff watch',
  cutoffDescription: 'Based on the tickets loaded in this queue.',
  noCutoff: 'No upcoming cutoff on loaded tickets',
  noSelection: 'Select a ticket to view details.',
});

// Visual only. Access control is enforced by the API, not by this organization metadata.
export function brandingFor(organization) {
  const tenant = organization?.branding;
  if (!tenant) return branding;
  const name = safeText(tenant.productName, branding.name);
  return {
    name,
    mark: name === branding.name ? branding.mark : name.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
    subtitle: branding.subtitle,
    logo: safeLogo(tenant.logoUrl) ?? branding.logo,
    accent: safeColour(tenant.accentColor, branding.accent),
    masthead: safeColour(tenant.primaryColor, branding.masthead),
  };
}

function contrastOnWhite(hex) {
  const channels = hex.slice(1).match(/.{2}/g).map(x => parseInt(x,16) / 255)
    .map(s => s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
  const luminance = .2126*channels[0] + .7152*channels[1] + .0722*channels[2];
  return 1.05 / (luminance + .05);
}
function darkenForWhite(hex) {
  let factor = 1, result = hex;
  const rgb = hex.slice(1).match(/.{2}/g).map(x => parseInt(x,16));
  while (contrastOnWhite(result) < 4.5 && factor > .1) {
    factor -= .06;
    result = '#' + rgb.map(channel => Math.round(channel * factor).toString(16).padStart(2,'0')).join('');
  }
  return result;
}
export function brandingVariables(appearance) {
  return {
    '--brand-accent': appearance.accent,
    '--brand-accent-ink': darkenForWhite(appearance.accent),
    '--brand-nav': appearance.masthead,
    '--brand-nav-text': contrastOnWhite(appearance.masthead) >= 4.5 ? '#fff' : '#141c25',
  };
}
