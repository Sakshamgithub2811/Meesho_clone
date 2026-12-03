import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { auth } from '../../../utils/firebase';
import { useSelector } from 'react-redux';
import { toast } from 'sonner';
import { API_V1_BASE } from '../../../config/apiConfig';
import {
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  Search,
  CheckCircle2,
  XCircle,
  X,
  Eye,
  Film,
  IndianRupee,
  Clock
} from 'lucide-react';

const isVideoUrl = (url = '') => /\.(mp4|webm|mov|avi|mpeg|3gp)(\?|$)/i.test(String(url));

export default function AdminSpfClaimsSection({ formatCurrency, formatDate, onStatsSync }) {
  const currentUser = useSelector((state) => state.user?.currentUser);

  const [claims, setClaims] = useState([]);
  const [stats, setStats] = useState({
    totalClaims: 0,
    underReview: 0,
    approved: 0,
    rejected: 0,
    totalApprovedAmount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  // Modal state
  const [selectedClaim, setSelectedClaim] = useState(null);
  const [approvedAmount, setApprovedAmount] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [reviewerNotes, setReviewerNotes] = useState('');
  const [resolving, setResolving] = useState(false);
  const [activeMediaUrl, setActiveMediaUrl] = useState(null);

  const getToken = async () => (await auth.currentUser?.getIdToken()) || currentUser?.id;

  const fetchSpfClaims = useCallback(async () => {
    try {
      setLoading(true);
      const token = await getToken();
      if (!token) return;

      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.append('status', statusFilter);
      if (searchTerm.trim()) params.append('search', searchTerm.trim());

      const res = await axios.get(`${API_V1_BASE}/admin-returns/spf-claims?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.data?.success) {
        setClaims(res.data.claims || []);
        if (res.data.stats) {
          setStats(res.data.stats);
          if (onStatsSync) onStatsSync(res.data.stats);
        }
      }
    } catch (error) {
      console.error('Error fetching admin SPF claims:', error);
      toast.error('Failed to load SPF claims', {
        description: error.response?.data?.message || error.message,
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchTerm, currentUser?.id]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchSpfClaims();
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchSpfClaims]);

  const openReviewModal = (claim) => {
    setSelectedClaim(claim);
    setApprovedAmount(String(claim.claimAmount || 0));
    setUtrNumber('');
    setReviewerNotes(claim.reviewerNotes || '');
  };

  const handleResolveClaim = async (action) => {
    if (!selectedClaim) return;
    if (action === 'REJECT' && !reviewerNotes.trim()) {
      toast.error('Please enter a rejection reason in Reviewer Remarks');
      return;
    }

    try {
      setResolving(true);
      const token = await getToken();
      if (!token) return;

      const res = await axios.patch(
        `${API_V1_BASE}/admin-returns/spf-claims/${selectedClaim.id}`,
        {
          action,
          approvedAmount: approvedAmount !== '' ? Number(approvedAmount) : selectedClaim.claimAmount,
          utrNumber: utrNumber.trim() || undefined,
          reviewerNotes: reviewerNotes.trim() || undefined,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data?.success) {
        toast.success(res.data.message);
        setSelectedClaim(null);
        fetchSpfClaims();
      }
    } catch (error) {
      toast.error('Failed to resolve SPF claim', {
        description: error.response?.data?.message || error.message,
      });
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total SPF Claims</span>
          <p className="text-2xl font-black text-slate-900 mt-1">{stats.totalClaims}</p>
          <span className="text-[11px] text-slate-400">Wrong / Empty Box Disputes</span>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-amber-200/80 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600">Pending Review</span>
          <p className="text-2xl font-black text-amber-600 mt-1">{stats.underReview}</p>
          <span className="text-[11px] text-amber-700/80">Awaiting Trust &amp; Safety check</span>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-emerald-200/80 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">Approved Claims</span>
          <p className="text-2xl font-black text-emerald-600 mt-1">{stats.approved}</p>
          <span className="text-[11px] text-emerald-700/80">Credited to Supplier Wallet</span>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-purple-200/80 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-purple-600">Total Reimbursed</span>
          <p className="text-2xl font-black text-purple-700 mt-1">{formatCurrency(stats.totalApprovedAmount)}</p>
          <span className="text-[11px] text-purple-600/80">100% Protection Payouts</span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'ALL', label: 'All Claims' },
            { id: 'UNDER_REVIEW', label: `Under Review (${stats.underReview})` },
            { id: 'APPROVED', label: 'Approved ✅' },
            { id: 'REJECTED', label: 'Rejected ❌' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                statusFilter === tab.id
                  ? 'bg-purple-700 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search store, order, product..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-purple-500 w-56"
            />
          </div>
          <button
            type="button"
            onClick={fetchSpfClaims}
            disabled={loading}
            className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            title="Refresh SPF Claims"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Claims Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center space-y-2">
            <RefreshCw className="w-7 h-7 text-purple-600 animate-spin mx-auto" />
            <p className="text-xs font-bold text-slate-500">Loading SPF Claims...</p>
          </div>
        ) : claims.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <ShieldCheck className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-slate-700">No SPF Claims Found</p>
            <p className="text-xs text-slate-400">Supplier unboxing disputes will appear here for Trust &amp; Safety review.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-bold border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">Claim &amp; Date</th>
                  <th className="py-3 px-4">Supplier Store</th>
                  <th className="py-3 px-4">Order &amp; Product</th>
                  <th className="py-3 px-4">Dispute Reason</th>
                  <th className="py-3 px-4">Evidence</th>
                  <th className="py-3 px-4">Claim Value</th>
                  <th className="py-3 px-4">Status / UTR</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {claims.map((claim) => {
                  const statusBadge =
                    claim.status === 'APPROVED'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : claim.status === 'REJECTED'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200';

                  return (
                    <tr key={claim.id} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4">
                        <span className="font-mono font-bold text-slate-900 block">
                          #{String(claim.id).slice(-8).toUpperCase()}
                        </span>
                        <span className="text-[11px] text-slate-400">{formatDate(claim.createdAt)}</span>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-bold text-slate-800">{claim.storeName}</p>
                        <p className="text-[11px] text-slate-400">{claim.storeEmail || claim.storePhone || '—'}</p>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-bold text-slate-800 max-w-[180px] truncate">{claim.productTitle}</p>
                        <p className="text-[11px] font-mono text-slate-500">#{String(claim.orderId).slice(-8).toUpperCase()}</p>
                      </td>
                      <td className="py-3.5 px-4 max-w-[200px]">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200 inline-block mb-1">
                          {claim.claimType}
                        </span>
                        <p className="text-[11px] text-slate-600 line-clamp-2">{claim.description}</p>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1">
                          {(claim.proofUrls || []).length > 0 ? (
                            claim.proofUrls.slice(0, 3).map((url, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => setActiveMediaUrl(url)}
                                className="cursor-pointer hover:scale-105 transition"
                                title="Preview proof media"
                              >
                                {isVideoUrl(url) ? (
                                  <div className="w-8 h-8 rounded-lg bg-purple-100 border border-purple-300 text-purple-700 flex items-center justify-center">
                                    <Film className="w-4 h-4" />
                                  </div>
                                ) : (
                                  <img
                                    src={url}
                                    alt="Proof"
                                    className="w-8 h-8 rounded-lg object-cover border border-slate-200"
                                  />
                                )}
                              </button>
                            ))
                          ) : (
                            <span className="text-slate-400 text-[11px]">None</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-black text-slate-900">
                        {formatCurrency(claim.claimAmount)}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${statusBadge}`}>
                          {claim.status === 'APPROVED' && <CheckCircle2 className="w-3 h-3" />}
                          {claim.status === 'REJECTED' && <XCircle className="w-3 h-3" />}
                          {claim.status === 'UNDER_REVIEW' && <Clock className="w-3 h-3" />}
                          <span>{claim.status}</span>
                        </span>
                        {claim.compensationUtr && (
                          <span className="block font-mono text-[10px] text-slate-500 mt-1">
                            {claim.compensationUtr}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openReviewModal(claim)}
                          className={`px-3 py-1.5 rounded-xl font-bold text-xs inline-flex items-center gap-1 cursor-pointer transition ${
                            claim.status === 'UNDER_REVIEW'
                              ? 'bg-purple-700 hover:bg-purple-800 text-white'
                              : 'border border-slate-200 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{claim.status === 'UNDER_REVIEW' ? 'Review & Settle' : 'Inspect'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Review & Reimbursement Modal */}
      {selectedClaim && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-purple-50 text-purple-700 text-xs font-bold mb-1">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>SPF Protection Claim Review</span>
                </div>
                <h3 className="text-lg font-black text-slate-900">
                  #{String(selectedClaim.id).slice(-8).toUpperCase()} • {selectedClaim.storeName}
                </h3>
                <p className="text-xs text-slate-500">
                  Order #{selectedClaim.orderId} • {selectedClaim.productTitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedClaim(null)}
                className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <p className="font-bold text-slate-700">Issue Type: <span className="text-purple-700">{selectedClaim.claimType}</span></p>
              <p className="text-slate-600">{selectedClaim.description || 'No description provided'}</p>
            </div>

            {/* Evidence Viewer */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">
                Unboxing Photos &amp; Video Evidence ({(selectedClaim.proofUrls || []).length})
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {(selectedClaim.proofUrls || []).map((url, idx) => (
                  <div
                    key={idx}
                    onClick={() => setActiveMediaUrl(url)}
                    className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 aspect-square cursor-pointer relative group"
                  >
                    {isVideoUrl(url) ? (
                      <div className="w-full h-full flex flex-col items-center justify-center bg-purple-950 text-white gap-1 p-2">
                        <Film className="w-7 h-7 text-purple-300" />
                        <span className="text-[10px] font-bold">Play Unboxing Video</span>
                      </div>
                    ) : (
                      <img src={url} alt={`Proof ${idx + 1}`} className="w-full h-full object-cover" />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Resolution Form */}
            {selectedClaim.status !== 'APPROVED' ? (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">
                      Compensation Amount (₹)
                    </label>
                    <div className="relative">
                      <IndianRupee className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="number"
                        min="0"
                        value={approvedAmount}
                        onChange={(e) => setApprovedAmount(e.target.value)}
                        className="w-full h-10 pl-8 pr-3 text-xs font-bold rounded-xl border border-slate-200 focus:border-purple-500 outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">
                      UTR Reference (Optional)
                    </label>
                    <input
                      type="text"
                      value={utrNumber}
                      onChange={(e) => setUtrNumber(e.target.value)}
                      placeholder="Auto-generates SPF-UTR if empty"
                      className="w-full h-10 px-3 text-xs font-mono rounded-xl border border-slate-200 focus:border-purple-500 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">
                    Trust &amp; Safety Reviewer Remarks
                  </label>
                  <textarea
                    rows={2}
                    value={reviewerNotes}
                    onChange={(e) => setReviewerNotes(e.target.value)}
                    placeholder="Verified unboxing proof; approving 100% supplier reimbursement..."
                    className="w-full p-3 text-xs rounded-xl border border-slate-200 focus:border-purple-500 outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={resolving}
                    onClick={() => handleResolveClaim('REJECT')}
                    className="px-4 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs cursor-pointer disabled:opacity-50"
                  >
                    Reject Claim
                  </button>
                  <button
                    type="button"
                    disabled={resolving}
                    onClick={() => handleResolveClaim('APPROVE')}
                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{resolving ? 'Processing...' : 'Approve & Credit Supplier Wallet'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                <p className="font-bold">✅ Claim Approved &amp; Credited to Supplier Wallet</p>
                <p>UTR: <span className="font-mono font-bold">{selectedClaim.compensationUtr}</span></p>
                <p>Notes: {selectedClaim.reviewerNotes}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Lightbox Media Modal */}
      {activeMediaUrl && (
        <div
          onClick={() => setActiveMediaUrl(null)}
          className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/80 cursor-zoom-out"
        >
          <div onClick={(e) => e.stopPropagation()} className="relative max-w-3xl bg-slate-900 rounded-2xl p-2 cursor-default">
            <button
              type="button"
              onClick={() => setActiveMediaUrl(null)}
              className="absolute top-3 right-3 p-2 rounded-full bg-black/60 text-white hover:bg-black cursor-pointer z-10"
            >
              <X className="w-5 h-5" />
            </button>
            {isVideoUrl(activeMediaUrl) ? (
              <video src={activeMediaUrl} controls autoPlay className="max-h-[80vh] rounded-xl bg-black" />
            ) : (
              <img src={activeMediaUrl} alt="Evidence" className="max-h-[80vh] rounded-xl object-contain" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
