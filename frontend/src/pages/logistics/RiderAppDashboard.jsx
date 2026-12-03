import React, { useState, useEffect, useCallback } from 'react';
import {
  Bike,
  PhoneCall,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  Wallet,
  IndianRupee,
  LogOut,
  Power,
  RefreshCw,
  Clock,
  ShieldAlert,
  KeyRound,
  History,
  Package,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { auth } from '../../utils/firebase';
import { useLogout } from '../../hooks/useLogout';
import { logisticsApi } from '../../services/logisticsApiService';
import ShipmentStatusBadge from '../../components/admin/logistics/ShipmentStatusBadge';
import { toast } from 'sonner';

const NDR_REASONS = [
  'CUSTOMER_UNAVAILABLE',
  'INCORRECT_ADDRESS',
  'CASH_NOT_READY',
  'CUSTOMER_REFUSED',
  'DOOR_LOCKED',
];

export default function RiderAppDashboard() {
  const handleLogout = useLogout('/rider/login');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('runsheet'); // runsheet | wallet | history

  // Delivery OTP Modal state
  const [deliveringParcel, setDeliveringParcel] = useState(null);
  const [otpInput, setOtpInput] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [receiverRelation, setReceiverRelation] = useState('SELF');
  const [deliveryPhotoUrl, setDeliveryPhotoUrl] = useState('');
  const [submittingOtp, setSubmittingOtp] = useState(false);

  // NDR Modal state
  const [failingParcel, setFailingParcel] = useState(null);
  const [ndrReason, setNdrReason] = useState('CUSTOMER_UNAVAILABLE');
  const [ndrRemarks, setNdrRemarks] = useState('');
  const [submittingNdr, setSubmittingNdr] = useState(false);

  const loadDashboard = useCallback(async (showToast = false) => {
    try {
      setLoading(true);
      const res = await logisticsApi.getMyRiderDashboard();
      if (res.success) {
        setData(res.data);
        if (showToast) toast.success('Runsheet synced with Hub');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not load Rider dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auth.currentUser) loadDashboard();
    const unsub = auth.onAuthStateChanged((u) => {
      if (u) loadDashboard();
    });
    return () => unsub();
  }, [loadDashboard]);

  const handleToggleShift = async () => {
    const rider = data?.rider;
    if (!rider) return;
    try {
      let coords = {};
      if (navigator.geolocation) {
        await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
              resolve();
            },
            () => resolve(),
            { timeout: 2500 }
          );
        });
      }
      const res = await logisticsApi.toggleRiderShift({
        isOnline: !rider.isOnline,
        ...coords,
      });
      if (res.success) {
        toast.success(res.message);
        loadDashboard();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not toggle shift status');
    }
  };

  const handleMaskedCall = async (parcel) => {
    try {
      const res = await logisticsApi.initiateMaskedCall(parcel.id);
      if (res.success) {
        toast.success(`Masked Call Connected via ${res.data?.virtualHelpline}`, {
          description: `Buyer privacy protected (${res.data?.maskedCustomerNumber}). Dial bridge active.`,
        });
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Call bridge failed');
    }
  };

  const handlePhotoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setDeliveryPhotoUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleConfirmDeliveryOtp = async (e) => {
    e.preventDefault();
    if (!deliveringParcel) return;
    if (!/^\d{4}$/.test(otpInput.trim())) {
      toast.error('Please enter the exact 4-digit Customer Delivery OTP.');
      return;
    }
    try {
      setSubmittingOtp(true);
      const res = await logisticsApi.deliverWithOtp(deliveringParcel.id, {
        otp: otpInput.trim(),
        receiverName: receiverName.trim(),
        receiverRelation,
        deliveryPhotoUrl: deliveryPhotoUrl || undefined,
      });
      if (res.success) {
        toast.success(res.message);
        setDeliveringParcel(null);
        setOtpInput('');
        setReceiverName('');
        setDeliveryPhotoUrl('');
        loadDashboard();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'OTP verification failed');
    } finally {
      setSubmittingOtp(false);
    }
  };

  const handleSubmitNdr = async (e) => {
    e.preventDefault();
    if (!failingParcel) return;
    try {
      setSubmittingNdr(true);
      const res = await logisticsApi.failDeliveryFromRider(failingParcel.id, {
        reasonCode: ndrReason,
        driverRemarks: ndrRemarks,
      });
      if (res.success) {
        toast.warning(res.message);
        setFailingParcel(null);
        setNdrRemarks('');
        loadDashboard();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not log NDR');
    } finally {
      setSubmittingNdr(false);
    }
  };

  const rider = data?.rider;
  const parcels = data?.activeParcels || [];
  const history = data?.completedHistory || [];

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col items-center pb-16">
      {/* Top Mobile Header */}
      <header className="w-full max-w-2xl bg-gradient-to-r from-[#b7004d] to-[#8b0039] text-white p-4 shadow-md sticky top-0 z-20">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-white/15">
              <Bike className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-sm font-extrabold leading-tight">
                {rider?.profile?.fullName || 'MShoppy Delivery Rider'}
              </h1>
              <p className="text-[11px] text-pink-100 font-mono">
                {rider?.riderCode || 'LOADING...'} • {rider?.assignedWarehouse?.name || 'Pending Hub Assignment'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {rider?.kycStatus === 'APPROVED' && (
              <button
                type="button"
                onClick={handleToggleShift}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-extrabold transition-all cursor-pointer ${
                  rider.isOnline ? 'bg-emerald-400 text-emerald-950 shadow-xs' : 'bg-white/20 text-white'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                {rider.isOnline ? 'ONLINE' : 'GO ONLINE'}
              </button>
            )}
            <button
              type="button"
              onClick={() => loadDashboard(true)}
              className="p-2 rounded-xl bg-white/15 hover:bg-white/25 cursor-pointer"
              title="Sync Runsheet"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="p-2 rounded-xl bg-white/15 hover:bg-white/25 cursor-pointer"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="w-full max-w-2xl p-4 space-y-4">
        {/* KYC Status Gate Notice */}
        {rider && rider.kycStatus !== 'APPROVED' && (
          <Card className="border-amber-300 bg-amber-50 shadow-xs">
            <CardContent className="p-4 flex items-start gap-3">
              <ShieldAlert className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-extrabold text-amber-950">
                  KYC Verification Status: {rider.kycStatus.replace(/_/g, ' ')}
                </h2>
                <p className="text-xs text-amber-800 mt-1 leading-relaxed">
                  {rider.kycStatus === 'PENDING_APPROVAL'
                    ? 'Your Courier Rider profile & vehicle details have been submitted. A Logistics Hub Manager will review your KYC and assign your Home Delivery Hub shortly.'
                    : 'Your rider account is currently inactive or rejected. Contact your Hub Supervisor for reactivation.'}
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Shift Metrics Strip */}
        {rider && (
          <div className="grid grid-cols-3 gap-2.5">
            <Card className="border border-gray-200 bg-white">
              <CardContent className="p-3 text-center">
                <div className="text-[11px] font-bold text-gray-500">Active Stops</div>
                <div className="text-xl font-black text-indigo-700 mt-0.5">{parcels.length}</div>
              </CardContent>
            </Card>
            <Card className="border border-gray-200 bg-white">
              <CardContent className="p-3 text-center">
                <div className="text-[11px] font-bold text-gray-500">COD Cash Held</div>
                <div className="text-xl font-black text-amber-700 mt-0.5">₹{rider.cashInHand || 0}</div>
                <div className="text-[10px] text-gray-400">Limit ₹{rider.cashLimit}</div>
              </CardContent>
            </Card>
            <Card className="border border-gray-200 bg-white">
              <CardContent className="p-3 text-center">
                <div className="text-[11px] font-bold text-gray-500">Total Earnings</div>
                <div className="text-xl font-black text-emerald-700 mt-0.5">₹{rider.totalEarnings || 0}</div>
                <div className="text-[10px] text-gray-400">{rider.totalDeliveries} delivered</div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Navigation Switch */}
        <div className="grid grid-cols-3 bg-white p-1 rounded-2xl border border-gray-200 shadow-xs">
          {[
            { id: 'runsheet', label: 'Runsheet', icon: Package },
            { id: 'wallet', label: 'Cash & Pay', icon: Wallet },
            { id: 'history', label: 'Completed', icon: History },
          ].map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer ${
                  active ? 'bg-[#b7004d] text-white' : 'text-gray-600'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {t.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: DELIVERY RUNSHEET */}
        {activeTab === 'runsheet' && (
          <div className="space-y-3">
            {loading ? (
              <p className="text-center text-xs text-gray-500 py-10">Syncing delivery runsheet...</p>
            ) : parcels.length === 0 ? (
              <Card className="border border-gray-200 bg-white">
                <CardContent className="p-10 text-center space-y-2">
                  <Package className="w-10 h-10 text-gray-300 mx-auto" />
                  <p className="text-sm font-bold text-gray-700">No Active Parcels Assigned</p>
                  <p className="text-xs text-gray-400">
                    Ask your Hub Manager to create a Delivery Runsheet (DRS) for your Rider Code ({rider?.riderCode}).
                  </p>
                </CardContent>
              </Card>
            ) : (
              parcels.map((p, idx) => {
                const addr = p.shippingAddressSnapshot || {};
                const isCod = (p.paymentMethod || '').toUpperCase() === 'COD';
                return (
                  <Card key={p.id} className="border border-gray-200 bg-white shadow-xs overflow-hidden">
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-md bg-gray-900 text-white text-[10px] font-extrabold">
                              STOP #{idx + 1}
                            </span>
                            <span className="font-mono text-xs font-bold text-[#b7004d]">{p.awbNumber}</span>
                          </div>
                          <h3 className="text-sm font-extrabold text-gray-900 mt-1">{addr.fullName || 'Customer'}</h3>
                        </div>
                        <div className="text-right">
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-black ${
                              isCod ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {isCod ? `COLLECT COD ₹${p.codAmount}` : 'PREPAID (₹0)'}
                          </span>
                          <div className="mt-1">
                            <ShipmentStatusBadge status={p.status} />
                          </div>
                        </div>
                      </div>

                      <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 text-xs text-gray-700 flex items-start gap-2">
                        <MapPin className="w-4 h-4 text-[#b7004d] shrink-0 mt-0.5" />
                        <div>
                          {[addr.addressLine1 || addr.address, addr.city, addr.state, addr.pincode || addr.pin].filter(Boolean).join(', ')}
                          <div className="text-[11px] text-gray-500 mt-0.5">
                            Contact: {p.maskedCustomerPhone || addr.phone || 'Masked'} • DRS: {p.runsheet?.runsheetNumber || 'Direct'}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => handleMaskedCall(p)}
                          className="h-9 rounded-xl text-xs border-blue-200 text-blue-700 hover:bg-blue-50 gap-1"
                        >
                          <PhoneCall className="w-3.5 h-3.5" /> Call Buyer
                        </Button>
                        <Button
                          type="button"
                          onClick={() => {
                            setDeliveringParcel(p);
                            setReceiverName(addr.fullName || 'Customer');
                          }}
                          className="h-9 rounded-xl text-xs bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                        >
                          <KeyRound className="w-3.5 h-3.5" /> Deliver (OTP)
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setFailingParcel(p)}
                          className="h-9 rounded-xl text-xs border-rose-200 text-rose-700 hover:bg-rose-50 gap-1"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" /> Failed/NDR
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </div>
        )}

        {/* TAB 2: CASH & PAYOUT WALLET */}
        {activeTab === 'wallet' && (
          <div className="space-y-4">
            <Card className="border border-gray-200 bg-white">
              <CardContent className="p-4 space-y-2">
                <h3 className="text-xs font-extrabold text-gray-700 uppercase">Delivery Earnings Ledger</h3>
                {(rider?.earnings || []).length === 0 ? (
                  <p className="text-xs text-gray-400 py-4 text-center">No parcel delivery earnings yet.</p>
                ) : (
                  rider.earnings.map((e) => (
                    <div key={e.id} className="flex items-center justify-between py-2 border-b border-gray-100 text-xs">
                      <div>
                        <div className="font-bold text-gray-800">{e.remarks || e.earningType}</div>
                        <div className="text-[10px] text-gray-400">{new Date(e.createdAt).toLocaleString('en-IN')}</div>
                      </div>
                      <span className="font-black text-emerald-600">+₹{e.amount}</span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card className="border border-gray-200 bg-white">
              <CardContent className="p-4 space-y-2">
                <h3 className="text-xs font-extrabold text-gray-700 uppercase">COD Cash Handover Ledger</h3>
                {(rider?.cashTransactions || []).length === 0 ? (
                  <p className="text-xs text-gray-400 py-4 text-center">No COD cash transactions recorded yet.</p>
                ) : (
                  rider.cashTransactions.map((c) => (
                    <div key={c.id} className="flex items-center justify-between py-2 border-b border-gray-100 text-xs">
                      <div>
                        <div className="font-bold text-gray-800">{c.remarks || c.transactionType}</div>
                        <div className="text-[10px] text-gray-400">{new Date(c.createdAt).toLocaleString('en-IN')}</div>
                      </div>
                      <span className={`font-black ${c.transactionType === 'HUB_DEPOSIT' ? 'text-emerald-600' : 'text-amber-700'}`}>
                        {c.transactionType === 'HUB_DEPOSIT' ? `−₹${c.amount} Settled` : `+₹${c.amount} Cash Held`}
                      </span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* TAB 3: COMPLETED HISTORY */}
        {activeTab === 'history' && (
          <div className="space-y-2.5">
            {history.length === 0 ? (
              <p className="text-center text-xs text-gray-400 py-10">No completed deliveries yet.</p>
            ) : (
              history.map((h) => (
                <Card key={h.id} className="border border-gray-200 bg-white">
                  <CardContent className="p-3.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-mono font-bold text-gray-900">{h.awbNumber}</div>
                      <div className="text-[11px] text-gray-500">
                        Receiver: {h.proofOfDelivery?.receiverName || 'Customer'} • OTP Verified: {h.proofOfDelivery?.otpVerified ? '✅' : '—'}
                      </div>
                    </div>
                    <ShipmentStatusBadge status={h.status} />
                  </CardContent>
                </Card>
              ))
            )}
          </div>
        )}
      </main>

      {/* 4-DIGIT OTP DELIVERY MODAL */}
      {deliveringParcel && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleConfirmDeliveryOtp} className="bg-white rounded-3xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-gray-900">Complete OTP Delivery</h3>
                <p className="text-[11px] text-gray-500">
                  AWB: {deliveringParcel.awbNumber} • {deliveringParcel.paymentMethod === 'COD' ? `Collect ₹${deliveringParcel.codAmount} Cash` : 'Prepaid Parcel'}
                </p>
              </div>
              <button type="button" onClick={() => setDeliveringParcel(null)} className="p-1 text-gray-400 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-extrabold text-[#b7004d]">4-Digit Customer Delivery OTP *</label>
              <Input
                required
                maxLength={4}
                inputMode="numeric"
                placeholder="Enter 4-digit OTP from customer..."
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="h-12 text-center text-xl font-mono font-black tracking-[0.6em] rounded-xl border-2 border-pink-200 focus:border-[#b7004d]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-bold text-gray-600">Receiver Name *</label>
                <Input required value={receiverName} onChange={(e) => setReceiverName(e.target.value)} className="h-9 mt-1 text-xs rounded-xl" />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Relation</label>
                <select value={receiverRelation} onChange={(e) => setReceiverRelation(e.target.value)} className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2 bg-white">
                  <option value="SELF">Self (Customer)</option>
                  <option value="FAMILY_MEMBER">Family Member</option>
                  <option value="NEIGHBOUR">Neighbour</option>
                  <option value="SECURITY">Security</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-[11px] font-bold text-gray-600">Doorstep Photo Proof (Optional)</label>
              <Input type="file" accept="image/*" capture="environment" onChange={handlePhotoUpload} className="h-9 mt-1 text-xs rounded-xl" />
            </div>

            <Button type="submit" disabled={submittingOtp} className="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs">
              {submittingOtp ? 'Verifying 4-Digit OTP...' : 'Verify OTP & Mark Delivered'}
            </Button>
          </form>
        </div>
      )}

      {/* NDR FAILURE MODAL */}
      {failingParcel && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleSubmitNdr} className="bg-white rounded-3xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-gray-900">Report Delivery Exception (NDR)</h3>
                <p className="text-[11px] text-gray-500">AWB: {failingParcel.awbNumber}</p>
              </div>
              <button type="button" onClick={() => setFailingParcel(null)} className="p-1 text-gray-400 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700">Reason Code</label>
              <select value={ndrReason} onChange={(e) => setNdrReason(e.target.value)} className="w-full h-10 mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white">
                {NDR_REASONS.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700">Rider Remarks</label>
              <Input placeholder="e.g. Gate locked, phone ringing no answer" value={ndrRemarks} onChange={(e) => setNdrRemarks(e.target.value)} className="h-10 mt-1 text-xs rounded-xl" />
            </div>

            <Button type="submit" disabled={submittingNdr} className="w-full h-10 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs">
              {submittingNdr ? 'Submitting NDR...' : 'Submit Failed Attempt'}
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}
