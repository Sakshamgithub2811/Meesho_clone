import { useState, useEffect, useCallback } from 'react';
import {
  Crown,
  Store,
  Users,
  Clock,
  CheckCircle2,
  XCircle,
  Search,
  Plus,
  KeyRound,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Copy,
  RefreshCw,
  IndianRupee,
  ShieldCheck,
  Power,
  Eye,
  EyeOff,
  X,
  Sparkles
} from 'lucide-react';
import { toast } from 'sonner';
import supplierApiService, {
  setImpersonatedStore,
  getImpersonatedStore
} from '../../../services/supplierApiService';

const STATUS_BADGES = {
  APPROVED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  PENDING: 'bg-amber-100 text-amber-800 border-amber-300',
  REJECTED: 'bg-rose-100 text-rose-800 border-rose-200',
  SUSPENDED: 'bg-slate-200 text-slate-700 border-slate-300',
};

const FILTER_TABS = [
  { id: 'ALL', label: 'All Stores' },
  { id: 'PENDING', label: '⏳ Pending Approval' },
  { id: 'APPROVED', label: '✅ Approved Active' },
  { id: 'REJECTED', label: '❌ Rejected' },
  { id: 'SUSPENDED', label: '🚫 Suspended' },
];

export default function SupplierSuperAdminConsole({ onEnterStore }) {
  const [owners, setOwners] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedStoreIds, setExpandedStoreIds] = useState(() => new Set());
  const [activeImpersonated, setActiveImpersonated] = useState(() => getImpersonatedStore());

  // Create Owner Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showCreatePwd, setShowCreatePwd] = useState(false);
  const [createForm, setCreateForm] = useState({
    fullName: '',
    storeName: '',
    email: '',
    phone: '',
    password: '',
    tier: 'Silver',
    gstin: '',
    pan: '',
    station: 'Main Office & Hub',
  });

  // Credential Slip Modal (Create Owner or Reset Password)
  const [credentialSlip, setCredentialSlip] = useState(null);

  // Reject Reason Modal
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState(false);

  // Suspend/Activate Owner Modal
  const [statusTarget, setStatusTarget] = useState(null);
  const [cascadeTeam, setCascadeTeam] = useState(true);

  const loadOwners = useCallback(async () => {
    try {
      setLoading(true);
      const res = await supplierApiService.fetchSuperAdminOwners({
        status: statusFilter,
        search: searchQuery.trim(),
      });
      setOwners(res.owners || []);
      setStats(res.stats || null);
    } catch (err) {
      toast.error(err.message || 'Failed to load supplier owners');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    Promise.resolve().then(() => loadOwners());
  }, [loadOwners]);

  useEffect(() => {
    const syncImp = () => setActiveImpersonated(getImpersonatedStore());
    window.addEventListener('supplier-impersonation-changed', syncImp);
    return () => window.removeEventListener('supplier-impersonation-changed', syncImp);
  }, []);

  const toggleExpand = (id) => {
    setExpandedStoreIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const generatePassword = (seedName = 'Owner') => {
    const clean = (seedName || 'Owner').trim().split(' ')[0].replace(/[^a-zA-Z]/g, '') || 'Owner';
    return `${clean}@${Math.floor(1000 + Math.random() * 9000)}`;
  };

  const copyText = async (text, label = 'Copied') => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied to clipboard`);
    } catch {
      toast.error('Clipboard copy failed');
    }
  };

  const handleCreateOwner = async (e) => {
    e.preventDefault();
    if (!createForm.fullName.trim() || !createForm.storeName.trim() || !createForm.email.trim()) {
      toast.error('Full Name, Store Name, and Email are required');
      return;
    }
    try {
      setCreating(true);
      const res = await supplierApiService.createSuperAdminOwner(createForm);
      toast.success(res.message || 'Supplier Owner created!');
      setShowCreateModal(false);
      setCreateForm({
        fullName: '',
        storeName: '',
        email: '',
        phone: '',
        password: '',
        tier: 'Silver',
        gstin: '',
        pan: '',
        station: 'Main Office & Hub',
      });
      if (res.credentials) {
        setCredentialSlip({
          title: `New Store Owner Created: ${res.owner?.storeName}`,
          ...res.credentials,
          name: res.owner?.fullName,
        });
      }
      loadOwners();
    } catch (err) {
      toast.error(err.message || 'Failed to create Supplier Owner');
    } finally {
      setCreating(false);
    }
  };

  const handleApproveOwner = async (owner) => {
    try {
      const res = await supplierApiService.reviewSuperAdminOwner(owner.id, 'APPROVE');
      toast.success(res.message || 'Store approved!');
      loadOwners();
    } catch (err) {
      toast.error(err.message || 'Approval failed');
    }
  };

  const handleRejectOwner = async (e) => {
    e.preventDefault();
    if (!rejectTarget) return;
    if (!rejectReason.trim()) {
      toast.error('Please enter a rejection reason');
      return;
    }
    try {
      setSubmittingDecision(true);
      const res = await supplierApiService.reviewSuperAdminOwner(
        rejectTarget.id,
        'REJECT',
        rejectReason.trim()
      );
      toast.success(res.message || 'Store rejected');
      setRejectTarget(null);
      setRejectReason('');
      loadOwners();
    } catch (err) {
      toast.error(err.message || 'Rejection failed');
    } finally {
      setSubmittingDecision(false);
    }
  };

  const handleConfirmStatusToggle = async () => {
    if (!statusTarget) return;
    const nextActive = statusTarget.isActive === false;
    try {
      const res = await supplierApiService.toggleSuperAdminOwnerStatus(
        statusTarget.id,
        nextActive,
        cascadeTeam
      );
      toast.success(res.message || 'Store status updated');
      setStatusTarget(null);
      loadOwners();
    } catch (err) {
      toast.error(err.message || 'Failed to update store status');
    }
  };

  const handleResetOwnerPassword = async (owner) => {
    try {
      const res = await supplierApiService.resetSuperAdminOwnerPassword(owner.id);
      toast.success(res.message || 'Owner password reset');
      setCredentialSlip({
        title: `Password Reset: ${owner.storeName} (Owner)`,
        name: res.name || owner.fullName,
        email: res.email || owner.email,
        password: res.newPassword,
        loginPath: '/supplier-login',
      });
    } catch (err) {
      toast.error(err.message || 'Failed to reset owner password');
    }
  };

  const handleResetStaffPassword = async (staff, storeName) => {
    try {
      const res = await supplierApiService.resetSuperAdminStaffPassword(staff.id);
      toast.success(res.message || 'Staff password reset');
      setCredentialSlip({
        title: `Staff Password Reset: ${staff.name} (${storeName})`,
        name: res.name || staff.name,
        email: res.email || staff.email,
        password: res.newPassword,
        loginPath: '/supplier-login',
      });
    } catch (err) {
      toast.error(err.message || 'Failed to reset staff password');
    }
  };

  const handleToggleStaffStatus = async (staff) => {
    try {
      const nextActive = !staff.isActive;
      const res = await supplierApiService.toggleSuperAdminStaffStatus(staff.id, nextActive);
      toast.success(res.message || 'Staff status updated');
      loadOwners();
    } catch (err) {
      toast.error(err.message || 'Failed to update staff status');
    }
  };

  const handleEnterStore = (owner) => {
    const selected = setImpersonatedStore(owner);
    if (selected) {
      toast.success(`Entered "${selected.storeName}" with 100% Super Admin access`);
      if (onEnterStore) onEnterStore(selected);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-[#3b1227] to-[#6b143b] text-white rounded-2xl p-6 shadow-lg border border-amber-400/30 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 bg-amber-400/20 border border-amber-300/40 text-amber-200 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider">
            <Crown className="w-3.5 h-3.5 text-amber-300" />
            <span>Singleton Supplier Super Admin Console</span>
          </div>
          <h1 className="text-2xl font-black tracking-tight">
            All Supplier Stores, Teams & Onboarding Command
          </h1>
          <p className="text-xs sm:text-sm text-pink-100/80 max-w-2xl">
            Review & approve new Supplier Owners, inspect nested store teams, create new stores directly, or enter any store panel with 100% access. Completely isolated from Admin Panel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadOwners}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold border border-white/15 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow-md transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create New Supplier Owner</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Total Store Owners</span>
            <Store className="w-4 h-4 text-[#b7004d]" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5">{stats?.totalOwners ?? 0}</p>
        </div>

        <div
          onClick={() => setStatusFilter('PENDING')}
          className={`rounded-xl border p-4 shadow-2xs cursor-pointer transition ${
            (stats?.pendingCount || 0) > 0
              ? 'bg-amber-50 border-amber-300 hover:bg-amber-100/70'
              : 'bg-white border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold text-amber-800">
            <span>⏳ Pending Approval</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-2xl font-black text-amber-900 mt-1.5">{stats?.pendingCount ?? 0}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Active Approved Stores</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-700 mt-1.5">{stats?.approvedCount ?? 0}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Total Team Members</span>
            <Users className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5">{stats?.totalStaff ?? 0}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Catalog & GMV</span>
            <IndianRupee className="w-4 h-4 text-purple-600" />
          </div>
          <p className="text-xl font-black text-slate-900 mt-1.5">
            ₹{Number(stats?.totalGmv || 0).toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500">{stats?.totalProducts ?? 0} active SKUs</p>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  active
                    ? 'bg-[#b7004d] text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {tab.label}
                {tab.id === 'PENDING' && (stats?.pendingCount || 0) > 0 && (
                  <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">
                    {stats.pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search store, owner, email, phone, GSTIN..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#b7004d]/30 focus:border-[#b7004d]"
          />
        </div>
      </div>

      {/* Owners & Teams List */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
          Loading Supplier Store Owners & Teams...
        </div>
      ) : owners.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <Store className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="text-sm font-bold text-slate-700">No Supplier Owners match this filter</p>
          <p className="text-xs text-slate-500">Try switching filter tabs or create a new Supplier Owner.</p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {owners.map((owner) => {
            const isExpanded = expandedStoreIds.has(owner.id);
            const isPending = owner.approvalStatus === 'PENDING';
            const isRejected = owner.approvalStatus === 'REJECTED';
            const isCurrentlyImpersonated = activeImpersonated?.id === owner.id;
            const badgeStyle = STATUS_BADGES[owner.effectiveState] || STATUS_BADGES.APPROVED;

            return (
              <div
                key={owner.id}
                className={`bg-white rounded-2xl border shadow-2xs transition overflow-hidden ${
                  isPending
                    ? 'border-amber-300 ring-1 ring-amber-200/70'
                    : isCurrentlyImpersonated
                    ? 'border-[#b7004d] ring-1 ring-[#b7004d]/30'
                    : 'border-slate-200'
                }`}
              >
                <div className="p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                  {/* Left: Owner & Store Identity */}
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#b7004d] to-pink-700 text-white font-black text-base flex items-center justify-center shrink-0 shadow-xs">
                      {(owner.storeName || owner.fullName || 'S').charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-black text-slate-900 truncate">
                          {owner.storeName}
                        </h3>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border uppercase ${badgeStyle}`}>
                          {owner.effectiveState}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                          {owner.tier} Tier
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            owner.kycStatus === 'APPROVED'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          KYC: {owner.kycStatus}
                        </span>
                        {isCurrentlyImpersonated && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                            ACTIVE CONTEXT
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        <span>
                          Owner: <strong className="text-slate-900">{owner.fullName}</strong>
                        </span>
                        <span>{owner.email}</span>
                        {owner.phone && <span>📞 {owner.phone}</span>}
                        {owner.gstin && <span>GSTIN: {owner.gstin}</span>}
                      </div>

                      {isRejected && owner.rejectionReason && (
                        <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1 inline-block">
                          Rejection Reason: {owner.rejectionReason}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Middle: Store Metrics */}
                  <div className="grid grid-cols-4 gap-3 sm:gap-5 bg-slate-50 rounded-xl px-3.5 py-2.5 border border-slate-200/80 text-center shrink-0">
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 uppercase">Team</p>
                      <p className="text-sm font-black text-slate-900">{owner.teamCount}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 uppercase">SKUs</p>
                      <p className="text-sm font-black text-slate-900">{owner.productCount}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 uppercase">Orders</p>
                      <p className="text-sm font-black text-slate-900">{owner.orderCount}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 uppercase">Revenue</p>
                      <p className="text-sm font-black text-emerald-700">
                        ₹{Number(owner.grossRevenue || 0).toLocaleString('en-IN')}
                      </p>
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isPending ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleApproveOwner(owner)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer shadow-xs"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve Store</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectTarget(owner);
                            setRejectReason('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition cursor-pointer shadow-xs"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleEnterStore(owner)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#b7004d] hover:bg-[#92003d] text-white text-xs font-bold transition cursor-pointer shadow-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open Store Panel (100%)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResetOwnerPassword(owner)}
                          className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold border border-slate-200 transition cursor-pointer"
                          title="Reset Store Owner Password"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>Reset Pwd</span>
                        </button>
                        {!isRejected && (
                          <button
                            type="button"
                            onClick={() => {
                              setStatusTarget(owner);
                              setCascadeTeam(true);
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                              owner.isActive === false
                                ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                                : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                            }`}
                          >
                            <Power className="w-3.5 h-3.5" />
                            <span>{owner.isActive === false ? 'Reactivate' : 'Suspend'}</span>
                          </button>
                        )}
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => toggleExpand(owner.id)}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Team ({owner.teamCount})</span>
                      {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Expanded Nested Team Hierarchy */}
                {isExpanded && (
                  <div className="border-t border-slate-200 bg-slate-50/70 px-4 sm:px-5 py-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#b7004d]" />
                        <span>Store Team Hierarchy — {owner.storeName}</span>
                      </h4>
                      <span className="text-[11px] text-slate-500">
                        Wallet Available: ₹{Number(owner.walletBalance || 0).toLocaleString('en-IN')} • Pending: ₹{Number(owner.walletPending || 0).toLocaleString('en-IN')}
                      </span>
                    </div>

                    {owner.teamMembers.length === 0 ? (
                      <div className="bg-white rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500 text-center">
                        No staff members added under this Store Owner yet. Click &ldquo;Open Store Panel (100%)&rdquo; → Team & RBAC to add Dispatch, Catalog, or Finance staff.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                        {owner.teamMembers.map((member) => (
                          <div
                            key={member.id}
                            className="bg-white rounded-xl border border-slate-200 p-3 flex flex-col justify-between gap-2.5 shadow-2xs"
                          >
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-black text-slate-900 truncate">
                                  {member.name}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                    member.isActive
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      : 'bg-rose-50 text-rose-700 border-rose-200'
                                  }`}
                                >
                                  {member.status}
                                </span>
                              </div>
                              <p className="text-[11px] font-semibold text-indigo-700">
                                {member.supplierRole} • {member.permissions?.length || 0} modules
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">{member.email}</p>
                              <p className="text-[11px] text-slate-500">
                                📞 {member.phone} • 📍 {member.station}
                              </p>
                            </div>

                            <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                              <button
                                type="button"
                                onClick={() => handleResetStaffPassword(member, owner.storeName)}
                                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold transition cursor-pointer"
                              >
                                <KeyRound className="w-3 h-3" />
                                <span>Reset Pwd</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleStaffStatus(member)}
                                className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                                  member.isActive
                                    ? 'bg-rose-50 hover:bg-rose-100 text-rose-700'
                                    : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                <Power className="w-3 h-3" />
                                <span>{member.isActive ? 'Suspend' : 'Activate'}</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create New Supplier Owner Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-300" />
                <h3 className="text-sm font-black">Create New Approved Supplier Owner</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateOwner} className="p-6 space-y-3.5 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Owner Full Name *</label>
                  <input
                    type="text"
                    required
                    value={createForm.fullName}
                    onChange={(e) => setCreateForm((p) => ({ ...p, fullName: e.target.value }))}
                    placeholder="e.g. Rajesh Patel"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Store Name *</label>
                  <input
                    type="text"
                    required
                    value={createForm.storeName}
                    onChange={(e) => setCreateForm((p) => ({ ...p, storeName: e.target.value }))}
                    placeholder="e.g. Surat Silk Emporium"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Login Email *</label>
                  <input
                    type="email"
                    required
                    value={createForm.email}
                    onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="owner@store.in"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Mobile Phone</label>
                  <input
                    type="tel"
                    value={createForm.phone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, phone: e.target.value }))}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-bold text-slate-700">Initial Password (min 6 chars or auto)</label>
                  <button
                    type="button"
                    onClick={() =>
                      setCreateForm((p) => ({ ...p, password: generatePassword(p.fullName) }))
                    }
                    className="text-[11px] font-bold text-[#b7004d] hover:underline cursor-pointer"
                  >
                    Auto-Generate
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showCreatePwd ? 'text' : 'password'}
                    value={createForm.password}
                    onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Leave blank to auto-generate"
                    className="w-full px-3 py-2 pr-9 text-xs rounded-lg border border-slate-200"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 cursor-pointer"
                  >
                    {showCreatePwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Tier</label>
                  <select
                    value={createForm.tier}
                    onChange={(e) => setCreateForm((p) => ({ ...p, tier: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="Silver">Silver</option>
                    <option value="Gold">Gold</option>
                    <option value="Platinum">Platinum</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">GSTIN</label>
                  <input
                    type="text"
                    value={createForm.gstin}
                    onChange={(e) => setCreateForm((p) => ({ ...p, gstin: e.target.value }))}
                    placeholder="Optional"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 uppercase"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">PAN</label>
                  <input
                    type="text"
                    value={createForm.pan}
                    onChange={(e) => setCreateForm((p) => ({ ...p, pan: e.target.value }))}
                    placeholder="Optional"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 uppercase"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Hub / Station</label>
                <input
                  type="text"
                  value={createForm.station}
                  onChange={(e) => setCreateForm((p) => ({ ...p, station: e.target.value }))}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                />
              </div>

              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-[11px] text-emerald-800 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>Created as <strong>APPROVED Store Owner (OWNER)</strong> with all 12 module permissions & Wallet initialized.</span>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-5 py-2 rounded-xl bg-[#b7004d] hover:bg-[#92003d] text-white text-xs font-black cursor-pointer disabled:opacity-60"
                >
                  {creating ? 'Creating...' : 'Create Store Owner'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-rose-200 overflow-hidden">
            <div className="px-5 py-4 bg-rose-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4" />
                <h3 className="text-sm font-black">Reject Supplier Registration</h3>
              </div>
              <button type="button" onClick={() => setRejectTarget(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRejectOwner} className="p-5 space-y-3.5">
              <p className="text-xs text-slate-600">
                Store: <strong className="text-slate-900">{rejectTarget.storeName}</strong> ({rejectTarget.email})
              </p>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Rejection Reason *
                </label>
                <textarea
                  rows={3}
                  required
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="e.g. Invalid GSTIN or incomplete business details..."
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingDecision}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer disabled:opacity-60"
                >
                  {submittingDecision ? 'Rejecting...' : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Suspend / Reactivate Owner Modal */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <h3 className="text-sm font-black">
                {statusTarget.isActive === false ? 'Reactivate Store Owner' : 'Suspend Store Owner'}
              </h3>
              <button type="button" onClick={() => setStatusTarget(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600">
                {statusTarget.isActive === false
                  ? `Reactivate "${statusTarget.storeName}" so the owner can log in again?`
                  : `Suspend "${statusTarget.storeName}"? The owner will be blocked from logging into the Supplier Panel.`}
              </p>

              {statusTarget.teamCount > 0 && (
                <label className="flex items-start gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cascadeTeam}
                    onChange={(e) => setCascadeTeam(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Cascade to Team ({statusTarget.teamCount} members):</strong> Also{' '}
                    {statusTarget.isActive === false ? 'reactivate' : 'suspend'} all staff members under this store.
                  </span>
                </label>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setStatusTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmStatusToggle}
                  className={`px-4 py-2 rounded-xl text-white text-xs font-black cursor-pointer ${
                    statusTarget.isActive === false
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {statusTarget.isActive === false ? 'Confirm Reactivate' : 'Confirm Suspend'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Copyable Credential Slip Modal */}
      {credentialSlip && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-emerald-200 overflow-hidden">
            <div className="px-5 py-4 bg-emerald-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4" />
                <h3 className="text-sm font-black">{credentialSlip.title}</h3>
              </div>
              <button type="button" onClick={() => setCredentialSlip(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs font-mono">
                {credentialSlip.name && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Name:</span>
                    <span className="font-bold text-slate-900">{credentialSlip.name}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">Email:</span>
                  <span className="font-bold text-slate-900">{credentialSlip.email}</span>
                </div>
                {credentialSlip.phone && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Phone:</span>
                    <span className="font-bold text-slate-900">{credentialSlip.phone}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">Password:</span>
                  <span className="font-black text-[#b7004d]">{credentialSlip.password}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Login URL:</span>
                  <span className="font-bold text-slate-900">{credentialSlip.loginPath || '/supplier-login'}</span>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      `Store Login Credentials\nName: ${credentialSlip.name || ''}\nEmail: ${credentialSlip.email}\nPassword: ${credentialSlip.password}\nLogin: ${window.location.origin}${credentialSlip.loginPath || '/supplier-login'}`,
                      'Login slip'
                    )
                  }
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Credential Slip</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCredentialSlip(null)}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
