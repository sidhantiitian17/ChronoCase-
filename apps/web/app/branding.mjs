const safeText = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 45) : fallback);
const safeColour = (value, fallback) => /^#[0-9a-fA-F]{6}$/.test(value ?? '') ? value : fallback;
const logoPath = process.env.NEXT_PUBLIC_PRODUCT_LOGO;
export const branding = Object.freeze({
  name: safeText(process.env.NEXT_PUBLIC_PRODUCT_NAME, 'ChronoCase'),
  mark: safeText(process.env.NEXT_PUBLIC_PRODUCT_MARK, 'C').slice(0, 3),
  subtitle: safeText(process.env.NEXT_PUBLIC_PRODUCT_TAGLINE, 'Travel operations desk'),
  logo: /^\/[^/][A-Za-z0-9/_.-]*$/.test(logoPath ?? '') ? logoPath : null,
  accent: safeColour(process.env.NEXT_PUBLIC_PRODUCT_ACCENT, '#176d59'),
  masthead: safeColour(process.env.NEXT_PUBLIC_PRODUCT_NAV, '#243955'),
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
