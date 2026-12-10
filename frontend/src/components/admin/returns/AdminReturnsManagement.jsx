import { API_V1_BASE } from '../../../config/apiConfig';
import { useState, useEffect } from 'react';
import axios from 'axios';
import { auth } from '../../../utils/firebase';
import { resolveClientAuthToken } from '../../../utils/authToken';
import { useSelector } from 'react-redux';
import { toast } from 'sonner';
import { exportToCsv } from '../../../utils/csvExporter';

import ReturnsStatsGrid from './ReturnsStatsGrid';
import FilterBar from '../../common/FilterBar';
import ReturnsTable from './ReturnsTable';
import ReturnReviewModal from './ReturnReviewModal';
import AdminSpfClaimsSection from './AdminSpfClaimsSection';
import { RotateCcw, ShieldAlert } from 'lucide-react';

const RETURN_STATUS_TABS = [
  { id: 'ALL', label: 'All Requests' },
  { id: 'requested', label: 'Pending Review ⏳' },
  { id: 'approved', label: 'Pickup Scheduled 🚚' },
  { id: 'picked_up', label: 'Picked Up 📦' },
  { id: 'received_at_hub', label: 'Received at Hub' },
  { id: 'qc_rejected', label: 'QC Rejected' },
  { id: 'refunded', label: 'Refunded ✅' },
  { id: 'rejected', label: 'Rejected ❌' }
];

export default function AdminReturnsManagement() {
  const currentUser = useSelector((state) => state.user?.currentUser);

  const [returns, setReturns] = useState([]);
  const [stats, setStats] = useState({
    totalReturns: 0,
    pendingApproval: 0,
    approvedForPickup: 0,
    pickedUp: 0,
    refunded: 0,
    rejected: 0
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  // Selected Return for review modal
  const [selectedReturn, setSelectedReturn] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [sectionMode, setSectionMode] = useState('returns'); // 'returns' | 'spf_claims'
  const [spfPendingCount, setSpfPendingCount] = useState(0);

  // Format currency helper
  const formatCurrency = (amount) => {
    return `₹${Number(amount || 0).toLocaleString('en-IN')}`;
  };

  // Format date helper
  const formatDate = (dateString) => {
    if (!dateString) return '—';
    return new Date(dateString).toLocaleDateString('en-IN', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  // Fetch return requests from backend
  const fetchReturns = async (isManual = false) => {
    try {
      if (isManual) setRefreshing(true);
      else setLoading(true);

      const token = await resolveClientAuthToken('admin');
      if (!token) return;
      const params = new URLSearchParams();

      if (statusFilter !== 'ALL') params.append('status', statusFilter);
      if (searchTerm.trim()) params.append('search', searchTerm.trim());

      const res = await axios.get(
        `${API_V1_BASE}/admin-returns?${params.toString()}`,
        {
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      if (res.data.success) {
        setReturns(res.data.returnRequests || []);
        if (res.data.stats) {
          setStats(res.data.stats);
        }
        if (isManual) {
          toast.success("Returns Synced", {
            description: "Return requests refreshed from database."
          });
        }
      }
    } catch (error) {
      console.error('Error fetching return requests:', error);
      toast.error('Failed to load return requests', {
        description: error.response?.data?.message || error.message
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (auth?.currentUser || currentUser?.id) {
      Promise.resolve().then(() => fetchReturns());
      // Sync pending SPF claims badge on mount
      resolveClientAuthToken('admin').then((tok) => {
        if (!tok) return;
        axios
          .get(`${API_V1_BASE}/admin-returns/spf-claims`, { headers: { Authorization: `Bearer ${tok}` } })
          .then((r) => {
            if (r.data?.stats) setSpfPendingCount(Number(r.data.stats.underReview || 0));
          })
          .catch(() => {});
      });
    }
    const unsubscribe = auth?.onAuthStateChanged((user) => {
      if (user) {
        fetchReturns();
      }
    });
    return () => unsubscribe?.();
  }, [statusFilter]);

  // Debounced search
  useEffect(() => {
    const handler = setTimeout(() => {
      fetchReturns();
    }, 350);

    return () => clearTimeout(handler);
  }, [searchTerm]);

  // Update return status handler
  const handleUpdateStatus = async (returnId, newStatus) => {
    try {
      setActionLoading(true);
      const token = await resolveClientAuthToken('admin');
      if (!token) return;

      const res = await axios.patch(
        `${API_V1_BASE}/admin-returns/${returnId}/status`,
        { status: newStatus },
        {
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      if (res.data.success) {
        toast.success(`Claim marked as ${newStatus}`, {
          description: `Return #${returnId.slice(0, 8)} status updated successfully.`
        });

        // Update local state
        const updated = res.data.returnRequest;
        setReturns((prev) =>
          prev.map((r) => (r.id === returnId ? { ...r, ...updated } : r))
        );

        setSelectedReturn(null);
        // Refresh aggregate counts
        fetchReturns(true);
      }
    } catch (error) {
      console.error('Error updating return request:', error);
      toast.error('Failed to update claim', {
        description: error.response?.data?.message || error.message
      });
    } finally {
      setActionLoading(false);
    }
  };

  // ── 5. EXPORT RETURNS REPORT TO CSV ─────────────────────────────────
  const handleExportReturns = () => {
    exportToCsv({
      data: returns,
      filename: `returns_report_${statusFilter.toLowerCase()}`,
      columns: [
        { key: 'id', label: 'Return Claim ID' },
        { key: 'orderId', label: 'Order ID' },
        { key: 'createdAt', label: 'Claim Date', formatter: (val) => formatDate(val) },
        { key: 'order.user.fullName', label: 'Customer Name' },
        { key: 'order.user.phone', label: 'Customer Phone' },
        { key: 'order.user.email', label: 'Customer Email' },
        { key: 'reason', label: 'Return Reason' },
        { key: 'status', label: 'Status', formatter: (val) => String(val || '').toUpperCase() },
        { key: 'order.totalAmount', label: 'Order Value (₹)' }
      ]
    });
  };

  return (
    <div className="space-y-6">
      {/* Mode Switcher: Customer Returns vs Supplier SPF Claims */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setSectionMode('returns')}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-2 transition cursor-pointer ${
            sectionMode === 'returns'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Customer Return Requests</span>
        </button>

        <button
          type="button"
          onClick={() => setSectionMode('spf_claims')}
          className={`px-4 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-2 transition cursor-pointer ${
            sectionMode === 'spf_claims'
              ? 'bg-purple-700 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Supplier SPF Protection Claims</span>
          {spfPendingCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-400 text-slate-900 font-black">
              {spfPendingCount} Pending
            </span>
          )}
        </button>
      </div>

      {sectionMode === 'spf_claims' ? (
        <AdminSpfClaimsSection
          formatCurrency={formatCurrency}
          formatDate={formatDate}
          onStatsSync={(s) => setSpfPendingCount(Number(s?.underReview || 0))}
        />
      ) : (
        <>
          {/* ── 1. KPI STATS CARDS ────────────────────────────────────────── */}
          <ReturnsStatsGrid stats={stats} />

          {/* ── 2. FILTER & SEARCH BAR ────────────────────────────────────── */}
          <FilterBar
            searchPlaceholder="Search by claim ID, order ID, customer, or reason..."
            searchValue={searchTerm}
            onSearchChange={setSearchTerm}
            tabs={RETURN_STATUS_TABS}
            activeTab={statusFilter}
            onTabChange={setStatusFilter}
            totalCount={returns.length}
            countLabel="Return Claims"
            onRefresh={() => fetchReturns(true)}
            refreshing={refreshing}
            onExport={handleExportReturns}
            exportLabel="Export Returns"
          />

          {/* ── 3. RETURNS DATA TABLE ─────────────────────────────────────── */}
          <ReturnsTable
            returns={returns}
            loading={loading}
            onOpenReview={(ret) => setSelectedReturn(ret)}
            formatDate={formatDate}
            formatCurrency={formatCurrency}
          />

          {/* ── 4. RETURN REVIEW & CLAIM MODAL ────────────────────────────── */}
          {selectedReturn && (
            <ReturnReviewModal
              returnReq={selectedReturn}
              onClose={() => setSelectedReturn(null)}
              onUpdateStatus={handleUpdateStatus}
              actionLoading={actionLoading}
              formatDate={formatDate}
              formatCurrency={formatCurrency}
            />
          )}
        </>
      )}
    </div>
  );
}
