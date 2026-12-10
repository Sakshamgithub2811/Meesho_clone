import { Link, Navigate, useLocation } from 'react-router-dom';

export default function PayoutConfirmation() {
  const { state } = useLocation();
  if (!state?.txnId) return <Navigate to="/reseller-wallet" replace />;

  return (
    <main className="mx-auto max-w-lg p-6 md:py-16">
      <h1 className="text-2xl font-bold text-slate-900">Withdrawal requested</h1>
      <dl className="mt-6 grid grid-cols-2 gap-y-3 rounded-lg border p-4 text-sm">
        <dt>Amount</dt><dd>₹{Number(state.amount).toLocaleString('en-IN')}</dd>
        <dt>Destination</dt><dd>{state.destination}</dd>
        <dt>Reference</dt><dd className="break-all">{state.txnId}</dd>
        <dt>Status</dt><dd>Pending review</dd>
      </dl>
      <Link to="/reseller-wallet" className="mt-6 inline-flex font-semibold text-[#b7004d]">
        Back to wallet
      </Link>
    </main>
  );
}
