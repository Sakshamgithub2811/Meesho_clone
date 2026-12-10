import { useState, useEffect, useCallback } from 'react';
import {
  Bike,
  PhoneCall,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  Wallet,
  LogOut,
  Power,
  RefreshCw,
  ShieldAlert,
  KeyRound,
  History,
  Package,
  RotateCcw,
  Camera,
  ShieldCheck,
  XCircle,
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

const REVERSE_QC_ITEMS = [
  {
    key: 'tagIntact',
    label: 'Tag Intact',
    desc: 'Original brand tags & price barcode attached',
  },
  {
    key: 'packagingIntact',
    label: 'Packaging Sealed',
    desc: 'Original inner pouch, box & invoice present',
  },
  {
    key: 'itemMatches',
    label: 'Product Matches Order',
    desc: 'Item color, style & category match order record',
  },
  {
    key: 'unusedCondition',
    label: 'Unused / Unworn',
    desc: 'Clean, unwashed & free of perfume or stains',
  },
];

const DEFAULT_REVERSE_CHECKLIST = {
  tagIntact: true,
  packagingIntact: true,
  itemMatches: true,
  unusedCondition: true,
};

const MAX_REVERSE_QC_PHOTOS = 4;
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;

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

  // Reverse Pickup QC Modal state
  const [reverseQcParcel, setReverseQcParcel] = useState(null);
  const [reverseOtpInput, setReverseOtpInput] = useState('');
  const [reverseChecklist, setReverseChecklist] = useState({ ...DEFAULT_REVERSE_CHECKLIST });
  const [reverseQcPhotos, setReverseQcPhotos] = useState([]);
  const [reversePhotoUrlInput, setReversePhotoUrlInput] = useState('');
  const [reverseQcNotes, setReverseQcNotes] = useState('');
  const [reverseRejectMode, setReverseRejectMode] = useState(false);
  const [reverseRejectionReason, setReverseRejectionReason] = useState('');
  const [submittingReverseQc, setSubmittingReverseQc] = useState(false);

  const loadDashboard = useCallback(async (showToast = false, { silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      const res = await logisticsApi.getMyRiderDashboard();
      if (res.success) {
        setData(res.data);
        if (showToast) toast.success('Runsheet synced with Hub');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not load Rider dashboard');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!reverseQcParcel) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submittingReverseQc) {
        setReverseQcParcel(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reverseQcParcel, submittingReverseQc]);

  useEffect(() => {
    let active = true;
    if (auth.currentUser) {
      Promise.resolve().then(() => {
        if (active) loadDashboard();
      });
    }
    const unsub = auth.onAuthStateChanged((u) => {
      if (u && active) loadDashboard();
    });
    return () => {
      active = false;
      unsub();
    };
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

  const openReverseQcModal = (parcel) => {
    setReverseQcParcel(parcel);
    setReverseOtpInput('');
    setReverseChecklist({ ...DEFAULT_REVERSE_CHECKLIST });
    setReverseQcPhotos([]);
    setReversePhotoUrlInput('');
    setReverseQcNotes('');
    setReverseRejectMode(false);
    setReverseRejectionReason('');
  };

  const handleReversePhotoUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS) {
      toast.error(`Maximum ${MAX_REVERSE_QC_PHOTOS} QC photos allowed.`);
      e.target.value = '';
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      toast.error('Photo exceeds 1.5MB limit. Please capture a smaller image.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (dataUrl) {
        setReverseQcPhotos((prev) =>
          prev.length >= MAX_REVERSE_QC_PHOTOS ? prev : [...prev, dataUrl]
        );
        toast.success('QC photo proof attached');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleAddReversePhotoUrl = () => {
    if (reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS) {
      toast.error(`Maximum ${MAX_REVERSE_QC_PHOTOS} QC photos allowed.`);
      return;
    }
    const trimmed = reversePhotoUrlInput.trim();
    if (!trimmed) return;
    if (!/^https?:\/\/|^data:image\//i.test(trimmed)) {
      toast.error('Enter a valid http(s) image URL');
      return;
    }
    setReverseQcPhotos((prev) => [...prev, trimmed]);
    setReversePhotoUrlInput('');
  };

  const handleToggleChecklistItem = (key) => {
    setReverseChecklist((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleSubmitReverseQc = async (decision) => {
    if (!reverseQcParcel) return;
    const cleanOtp = reverseOtpInput.trim();
    if (!/^\d{4}$/.test(cleanOtp)) {
      toast.error('Please enter the 4-digit Customer Return Pickup OTP.');
      return;
    }

    if (decision === 'PASS') {
      const allChecked = REVERSE_QC_ITEMS.every((item) => Boolean(reverseChecklist[item.key]));
      if (!allChecked) {
        toast.error('All 4 QC checks must pass before accepting pickup. Use Reject Pickup if an item fails.');
        return;
      }
      if (reverseQcPhotos.length === 0) {
        toast.error('Please capture or add at least 1 QC photo proof before completing pickup.');
        return;
      }
    } else if (!reverseRejectionReason.trim()) {
      setReverseRejectMode(true);
      toast.error('Please provide a clear rejection reason before rejecting pickup.');
      return;
    }

    try {
      setSubmittingReverseQc(true);
      let geoLocation;
      if (navigator.geolocation) {
        await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              geoLocation = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
              resolve();
            },
            () => resolve(),
            { timeout: 2000 }
          );
        });
      }

      const res = await logisticsApi.submitReversePickupQc(reverseQcParcel.id, {
        otp: cleanOtp,
        decision,
        qcChecklist: reverseChecklist,
        qcPhotos: reverseQcPhotos,
        qcNotes: reverseQcNotes.trim() || undefined,
        rejectionReason: decision === 'REJECT' ? reverseRejectionReason.trim() : undefined,
        geoLocation,
      });

      if (res.success) {
        const updatedShipment = res.data?.shipment;
        setData((prev) => {
          if (!prev) return prev;
          const remainingActive = (prev.activeParcels || []).filter((item) => item.id !== reverseQcParcel.id);
          const nextHistoryEntry = updatedShipment
            ? {
                ...reverseQcParcel,
                ...updatedShipment,
                proofOfDelivery: res.data?.proofOfDelivery || reverseQcParcel.proofOfDelivery,
              }
            : null;
          return {
            ...prev,
            activeParcels: remainingActive,
            completedHistory: nextHistoryEntry
              ? [nextHistoryEntry, ...(prev.completedHistory || [])]
              : prev.completedHistory || [],
          };
        });
        toast.success(res.message);
        setReverseQcParcel(null);
        loadDashboard(false, { silent: true });
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reverse pickup QC submission failed');
    } finally {
      setSubmittingReverseQc(false);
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
                const isReverseTask = Boolean(p.isReverse || p.shipmentType === 'REVERSE_PICKUP');
                const isCod = !isReverseTask && (p.paymentMethod || '').toUpperCase() === 'COD';
                const primaryItemTitle = p.items?.[0]?.product?.title;
                return (
                  <Card
                    key={p.id}
                    className={`border bg-white shadow-xs overflow-hidden ${
                      isReverseTask ? 'border-pink-200' : 'border-gray-200'
                    }`}
                  >
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md bg-gray-900 text-white text-[10px] font-extrabold">
                              STOP #{idx + 1}
                            </span>
                            {isReverseTask && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-pink-100 text-[#b7004d] border border-pink-200 text-[10px] font-black">
                                <RotateCcw className="w-3 h-3" /> REVERSE PICKUP
                              </span>
                            )}
                            <span className="font-mono text-xs font-bold text-[#b7004d] break-all">{p.awbNumber}</span>
                          </div>
                          <h3 className="text-sm font-extrabold text-gray-900 mt-1">{addr.fullName || 'Customer'}</h3>
                          {primaryItemTitle && (
                            <p className="text-[11px] text-gray-600 truncate mt-0.5">{primaryItemTitle}</p>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          {isReverseTask ? (
                            <span className="px-2.5 py-1 rounded-full text-xs font-black bg-pink-50 text-[#b7004d] border border-pink-200">
                              DOORSTEP QC
                            </span>
                          ) : (
                            <span
                              className={`px-2.5 py-1 rounded-full text-xs font-black ${
                                isCod ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {isCod ? `COLLECT COD ₹${p.codAmount}` : 'PREPAID (₹0)'}
                            </span>
                          )}
                          <div className="mt-1">
                            <ShipmentStatusBadge status={p.status} />
                          </div>
                        </div>
                      </div>

                      {isReverseTask && p.returnReason && (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                          <span className="font-extrabold">Return Reason:</span> {p.returnReason}
                          {p.pickupSlot && (
                            <div className="text-[11px] text-amber-800 mt-0.5">Pickup Slot: {p.pickupSlot}</div>
                          )}
                        </div>
                      )}

                      <div className="p-2.5 rounded-xl bg-gray-50 border border-gray-100 text-xs text-gray-700 flex items-start gap-2">
                        <MapPin className="w-4 h-4 text-[#b7004d] shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          {[addr.addressLine1 || addr.address, addr.city, addr.state, addr.pincode || addr.pin].filter(Boolean).join(', ')}
                          <div className="text-[11px] text-gray-500 mt-0.5">
                            Contact: {p.maskedCustomerPhone || addr.phone || 'Masked'} • DRS: {p.runsheet?.runsheetNumber || 'Direct'}
                          </div>
                        </div>
                      </div>

                      {isReverseTask ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => handleMaskedCall(p)}
                            className="min-h-[44px] rounded-xl text-xs border-blue-200 text-blue-700 hover:bg-blue-50 gap-1.5"
                          >
                            <PhoneCall className="w-4 h-4" /> Call Customer
                          </Button>
                          <Button
                            type="button"
                            onClick={() => openReverseQcModal(p)}
                            className="min-h-[44px] rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white font-bold gap-1.5"
                          >
                            <ShieldCheck className="w-4 h-4" /> Inspect &amp; Reverse QC
                          </Button>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => handleMaskedCall(p)}
                            className="min-h-[44px] rounded-xl text-xs border-blue-200 text-blue-700 hover:bg-blue-50 gap-1"
                          >
                            <PhoneCall className="w-3.5 h-3.5" /> Call Buyer
                          </Button>
                          <Button
                            type="button"
                            onClick={() => {
                              setDeliveringParcel(p);
                              setReceiverName(addr.fullName || 'Customer');
                            }}
                            className="min-h-[44px] rounded-xl text-xs bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                          >
                            <KeyRound className="w-3.5 h-3.5" /> Deliver (OTP)
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setFailingParcel(p)}
                            className="min-h-[44px] rounded-xl text-xs border-rose-200 text-rose-700 hover:bg-rose-50 gap-1"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" /> Failed/NDR
                          </Button>
                        </div>
                      )}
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
              history.map((h) => {
                const isReverseHistory = Boolean(h.isReverse || h.shipmentType === 'REVERSE_PICKUP');
                return (
                  <Card key={h.id} className="border border-gray-200 bg-white">
                    <CardContent className="p-3.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-gray-900">{h.awbNumber}</span>
                          {isReverseHistory && (
                            <span className="px-1.5 py-0.5 rounded bg-pink-100 text-[#b7004d] text-[10px] font-black">
                              REVERSE PICKUP
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-gray-500 mt-0.5">
                          {isReverseHistory
                            ? `QC: ${h.reverseQcStatus || h.status}`
                            : `Receiver: ${h.proofOfDelivery?.receiverName || 'Customer'} • OTP Verified: ${h.proofOfDelivery?.otpVerified ? '✅' : '—'}`}
                        </div>
                      </div>
                      <ShipmentStatusBadge status={h.status} />
                    </CardContent>
                  </Card>
                );
              })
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

            <Button type="submit" disabled={submittingNdr} className="w-full min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs">
              {submittingNdr ? 'Submitting NDR...' : 'Submit Failed Attempt'}
            </Button>
          </form>
        </div>
      )}

      {/* REVERSE PICKUP DOORSTEP QC MODAL / DRAWER */}
      {reverseQcParcel && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reverse-qc-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submittingReverseQc) {
              setReverseQcParcel(null);
            }
          }}
        >
          <div className="bg-white rounded-t-3xl sm:rounded-3xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded-md bg-pink-100 text-[#b7004d] text-[10px] font-black">
                    REVERSE PICKUP QC
                  </span>
                  <span className="text-xs font-mono font-bold text-gray-700">{reverseQcParcel.awbNumber}</span>
                </div>
                <h3 id="reverse-qc-modal-title" className="text-sm font-extrabold text-gray-900 mt-1">
                  Doorstep Inspection &amp; OTP Pickup
                </h3>
                {reverseQcParcel.returnReason && (
                  <p className="text-xs text-amber-800 mt-0.5">Reason: {reverseQcParcel.returnReason}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setReverseQcParcel(null)}
                aria-label="Close Reverse QC Modal"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-gray-500 hover:bg-gray-100 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Customer Evidence Photos */}
            {Array.isArray(reverseQcParcel.returnImages) && reverseQcParcel.returnImages.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-gray-600 uppercase">Customer Return Evidence</span>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {reverseQcParcel.returnImages.map((imgUrl, idx) => (
                    <img
                      key={`${imgUrl}-${idx}`}
                      src={imgUrl}
                      alt={`Customer evidence ${idx + 1}`}
                      className="w-16 h-16 rounded-xl object-cover border border-gray-200 shrink-0"
                    />
                  ))}
                </div>
              </div>
            )}

            {/* 4-Digit Return Pickup OTP */}
            <div className="space-y-1.5">
              <label htmlFor="reverse-pickup-otp" className="text-xs font-extrabold text-[#b7004d] block">
                4-Digit Return Pickup OTP *
              </label>
              <Input
                id="reverse-pickup-otp"
                required
                maxLength={4}
                inputMode="numeric"
                placeholder="Enter 4-digit pickup OTP..."
                value={reverseOtpInput}
                onChange={(e) => setReverseOtpInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="h-12 min-h-[44px] text-center text-xl font-mono font-black tracking-[0.6em] rounded-xl border-2 border-pink-200 focus:border-[#b7004d]"
              />
            </div>

            {/* Structured 4-Point QC Checklist */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-gray-900">Doorstep QC Checklist *</span>
                <button
                  type="button"
                  onClick={() => setReverseChecklist({ ...DEFAULT_REVERSE_CHECKLIST })}
                  className="min-h-[44px] px-3 text-xs font-bold text-[#b7004d] hover:bg-pink-50 rounded-xl cursor-pointer"
                >
                  Pass All
                </button>
              </div>

              <div className="space-y-2">
                {REVERSE_QC_ITEMS.map((item) => {
                  const checked = Boolean(reverseChecklist[item.key]);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleToggleChecklistItem(item.key)}
                      aria-pressed={checked}
                      className={`w-full min-h-[44px] p-3 rounded-2xl border-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                        checked
                          ? 'border-emerald-200 bg-emerald-50/50'
                          : 'border-rose-200 bg-rose-50/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-gray-900">{item.label}</div>
                        <div className="text-[11px] text-gray-500">{item.desc}</div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-black shrink-0 flex items-center gap-1 ${
                          checked ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {checked ? 'PASS' : 'FAIL'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Photo Proof Upload / URL Capture */}
            <div className="space-y-2">
              <label className="text-xs font-extrabold text-gray-900 block">
                Photo Proof Capture ({reverseQcPhotos.length}/{MAX_REVERSE_QC_PHOTOS} attached) *
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <label
                  className={`min-h-[44px] px-3 py-2 rounded-xl border-2 border-dashed border-pink-300 bg-pink-50/50 text-xs font-bold text-[#b7004d] flex items-center justify-center gap-2 shrink-0 ${
                    reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS
                      ? 'cursor-not-allowed opacity-60'
                      : 'hover:bg-pink-50 cursor-pointer'
                  }`}
                >
                  <Camera className="w-4 h-4" />
                  <span>Capture / Upload Photo</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS}
                    onChange={handleReversePhotoUpload}
                    className="sr-only"
                  />
                </label>
                <div className="flex gap-1.5 flex-1">
                  <Input
                    type="url"
                    placeholder="Or paste photo URL (https://...)"
                    value={reversePhotoUrlInput}
                    disabled={reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS}
                    onChange={(e) => setReversePhotoUrlInput(e.target.value)}
                    className="min-h-[44px] text-xs rounded-xl"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={reverseQcPhotos.length >= MAX_REVERSE_QC_PHOTOS}
                    onClick={handleAddReversePhotoUrl}
                    className="min-h-[44px] px-3 rounded-xl text-xs font-bold shrink-0"
                  >
                    Add
                  </Button>
                </div>
              </div>

              {reverseQcPhotos.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {reverseQcPhotos.map((photo, index) => (
                    <div
                      key={`${photo.slice(0, 24)}-${index}`}
                      className="flex items-center gap-1 p-1 rounded-xl border border-gray-200 bg-gray-50 shrink-0"
                    >
                      <img
                        src={photo}
                        alt={`QC Proof ${index + 1}`}
                        className="w-14 h-14 rounded-lg object-cover border border-gray-200"
                      />
                      <button
                        type="button"
                        onClick={() => setReverseQcPhotos((prev) => prev.filter((_, i) => i !== index))}
                        aria-label={`Remove QC photo ${index + 1}`}
                        className="min-w-[44px] min-h-[44px] rounded-lg text-gray-600 hover:text-rose-700 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Optional Inspector Notes */}
            <div className="space-y-1">
              <label htmlFor="reverse-qc-notes" className="text-xs font-bold text-gray-700 block">
                Inspector Notes (Optional)
              </label>
              <Input
                id="reverse-qc-notes"
                placeholder="e.g. Brand tag intact, defect matches claim"
                value={reverseQcNotes}
                onChange={(e) => setReverseQcNotes(e.target.value)}
                className="min-h-[44px] text-xs rounded-xl"
              />
            </div>

            {/* Rejection Reason (Mandatory for REJECT) */}
            {reverseRejectMode && (
              <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 space-y-1.5">
                <label htmlFor="reverse-rejection-reason" className="text-xs font-extrabold text-rose-900 block">
                  Mandatory Rejection Reason *
                </label>
                <Input
                  id="reverse-rejection-reason"
                  placeholder="e.g. Brand tags cut / item heavily worn / wrong product"
                  value={reverseRejectionReason}
                  onChange={(e) => setReverseRejectionReason(e.target.value)}
                  className="min-h-[44px] text-xs rounded-xl bg-white border-rose-300"
                />
              </div>
            )}

            {/* Action Buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={submittingReverseQc}
                onClick={() => {
                  if (!reverseRejectMode) {
                    setReverseRejectMode(true);
                    return;
                  }
                  handleSubmitReverseQc('REJECT');
                }}
                className="min-h-[44px] rounded-xl border-rose-300 text-rose-700 hover:bg-rose-50 font-extrabold text-xs gap-1.5"
              >
                <XCircle className="w-4 h-4" />
                {reverseRejectMode ? 'CONFIRM REJECT PICKUP' : 'REJECT PICKUP'}
              </Button>
              <Button
                type="button"
                disabled={submittingReverseQc}
                onClick={() => handleSubmitReverseQc('PASS')}
                className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submittingReverseQc ? 'Submitting QC...' : 'PASS & PICK UP'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
