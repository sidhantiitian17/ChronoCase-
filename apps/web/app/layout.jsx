import './styles.css';
import { branding } from './branding.mjs';
export const metadata = { title: branding.name + ' | Operations desk', description: 'Travel operations workbench' };
export default function Layout({ children }) {
  return <html lang="en"><body style={{ '--brand-accent':branding.accent, '--brand-nav':branding.masthead }}><a href="#main-content" className="skip-link">Skip to content</a>{children}</body></html>;
}
