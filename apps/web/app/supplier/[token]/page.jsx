import SupplierThreadView from './thread.jsx';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Supplier conversation | ChronoCase', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default async function SupplierPage({ params }) {
  const { token } = await params;
  return <SupplierThreadView key={token} token={token}/>;
}
