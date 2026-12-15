import { branding } from './branding.mjs';

export default function Brand({ appearance = branding }) {
  return <div className="brand">
    {appearance.logo
      ? <img className="brand-logo" src={appearance.logo} width={34} height={34} alt="" />
      : <span className="mark" aria-hidden="true">{appearance.mark}</span>}
    <span>{appearance.name}<small>{appearance.subtitle}</small></span>
  </div>;
}
