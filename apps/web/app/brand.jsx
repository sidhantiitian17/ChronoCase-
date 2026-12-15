import { branding } from './branding.mjs';

export default function Brand() {
  return <div className="brand">
    {branding.logo
      ? <img className="brand-logo" src={branding.logo} width={34} height={34} alt="" />
      : <span className="mark" aria-hidden="true">{branding.mark}</span>}
    <span>{branding.name}<small>{branding.subtitle}</small></span>
  </div>;
}
