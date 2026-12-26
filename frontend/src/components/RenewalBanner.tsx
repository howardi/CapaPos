import { Link } from 'react-router-dom';
import { AlertTriangle, Download, RefreshCw } from 'lucide-react';
import { useSubscription } from '../context/SubscriptionContext';
import { useAuth } from '../context/AuthContext';

export function RenewalBanner() {
  const { user } = useAuth();
  const { subscription, hardBlocked, renewalNeeded } = useSubscription();

  if (!user || user.role !== 'owner_admin') return null;
  if (!subscription || (!hardBlocked && !renewalNeeded)) return null;

  return (
    <div
      className={`mb-4 flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm ${
        hardBlocked
          ? 'border-red-500/40 bg-red-500/10 text-red-200'
          : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
      }`}
      role="alert"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 text-xs leading-relaxed">
        {hardBlocked
          ? 'Your subscription has expired. Creating new branches, users and repairs is paused — your sales history, offline checkout and exports are still available.'
          : `Your ${subscription.plan_id} subscription needs renewal. Renew before the grace period ends to avoid interruptions.`}
      </span>
      <div className="flex gap-2">
        <Link to="/subscription" className="btn-primary !px-3 !py-1.5 !text-xs">
          <RefreshCw className="h-3.5 w-3.5" /> Renew now
        </Link>
        <Link to="/import-export" className="btn-secondary !px-3 !py-1.5 !text-xs">
          <Download className="h-3.5 w-3.5" /> Export data
        </Link>
      </div>
    </div>
  );
}
