import { useState, useEffect } from 'react';
import {
  X,
  Truck,
  MapPin,
  Printer,
  FileText,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Package,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import ShipmentStatusBadge from './ShipmentStatusBadge';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

const NEXT_STATUS_OPTIONS = {
  ORDER_CONFIRMED: ['READY_FOR_DISPATCH', 'CANCELLED'],
  AWAITING_FULFILLMENT: ['READY_FOR_DISPATCH', 'CANCELLED'],
  READY_FOR_DISPATCH: ['PICKUP_SCHEDULED', 'PICKED_UP', 'CANCELLED'],
  PICKUP_SCHEDULED: ['PICKED_UP', 'READY_FOR_DISPATCH', 'CANCELLED'],
  PICKED_UP: ['IN_TRANSIT', 'CANCELLED'],
  IN_TRANSIT: ['REACHED_DESTINATION_HUB', 'OUT_FOR_DELIVERY', 'DELAYED'],
  REACHED_DESTINATION_HUB: ['OUT_FOR_DELIVERY', 'DELAYED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_ATTEMPTED'],
  DELIVERY_ATTEMPTED: ['OUT_FOR_DELIVERY', 'RTO_INITIATED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'RTO_INITIATED'],
  RTO_INITIATED: ['RTO_IN_TRANSIT'],
  RTO_IN_TRANSIT: ['RETURNED_TO_WAREHOUSE'],
};

const NDR_REASONS = [
  'CUSTOMER_UNAVAILABLE',
  'INCORRECT_ADDRESS',
  'CASH_NOT_READY',
  'CUSTOMER_REFUSED',
  'DOOR_LOCKED',
];

export default function ShipmentDetailDrawer({ shipmentId, onClose, onUpdated }) {
  const [shipment, setShipment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');

  // Status transition form
  const [nextStatus, setNextStatus] = useState('');
  const [locationNote, setLocationNote] = useState('');
  const [remarksNote, setRemarksNote] = useState('');

  // NDR Attempt form
  const [showNdrForm, setShowNdrForm] = useState(false);
  const [ndrReason, setNdrReason] = useState('CUSTOMER_UNAVAILABLE');
  const [ndrRemarks, setNdrRemarks] = useState('');

  // POD form
  const [showPodForm, setShowPodForm] = useState(false);
  const [receiverName, setReceiverName] = useState('');
  const [receiverRelation, setReceiverRelation] = useState('SELF');
  const [receiverPhone, setReceiverPhone] = useState('');
  const [deliveryOtp, setDeliveryOtp] = useState('');

  const loadDetails = async () => {
    try {
      setLoading(true);
      const res = await logisticsApi.getShipmentById(shipmentId);
      if (res.success && res.data) {
        setShipment(res.data);
        const allowed = NEXT_STATUS_OPTIONS[res.data.status] || [];
        setNextStatus(allowed[0] || '');
      }
    } catch {
      toast.error('Failed to load shipment details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (shipmentId) Promise.resolve().then(() => loadDetails());
  }, [shipmentId]);

  const handleStatusUpdate = async (e) => {
    e.preventDefault();
    if (!nextStatus) return;
    try {
      setBusyAction('status');
      const res = await logisticsApi.updateShipmentStatus(shipment.id, {
        status: nextStatus,
        location: locationNote || undefined,
        remarks: remarksNote || undefined,
      });
      if (res.success) {
        toast.success(`Shipment updated to ${nextStatus}`);
        setLocationNote('');
        setRemarksNote('');
        await loadDetails();
        onUpdated?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message);
    } finally {
      setBusyAction('');
    }
  };

  const handleGenerateLabel = async () => {
    try {
      setBusyAction('label');
      const res = await logisticsApi.generateLabel(shipment.id);
      if (res.success) {
        const fileUrl = res.data?.fileUrl || res.document?.fileUrl;
        toast.success('4×6 Thermal Label Generated & Stored!');
        if (fileUrl) {
          window.open(fileUrl, '_blank', 'noopener,noreferrer');
        }
        await loadDetails();
        onUpdated?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to generate thermal label');
    } finally {
      setBusyAction('');
    }
  };

  const handleLogNdr = async (e) => {
    e.preventDefault();
    try {
      setBusyAction('ndr');
      const res = await logisticsApi.logNdrAttempt({
        shipmentId: shipment.id,
        reasonCode: ndrReason,
        driverRemarks: ndrRemarks,
      });
      if (res.success) {
        toast.warning(res.message);
        setShowNdrForm(false);
        setNdrRemarks('');
        await loadDetails();
        onUpdated?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message);
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitPod = async (e) => {
    e.preventDefault();
    if (!receiverName.trim()) {
      toast.error('Receiver name is required');
      return;
    }
    if (!/^\d{4}$/.test(deliveryOtp)) {
      toast.error('Enter the recipient’s four-digit delivery OTP');
      return;
    }
    try {
      setBusyAction('pod');
      const res = await logisticsApi.submitPod(shipment.id, {
        receiverName: receiverName.trim(),
        receiverRelation,
        receiverPhone: receiverPhone.trim() || undefined,
        deliveryOtp,
      });
      if (res.success) {
        toast.success(res.message);
        setShowPodForm(false);
        setDeliveryOtp('');
        await loadDetails();
        onUpdated?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message);
    } finally {
      setBusyAction('');
    }
  };

  if (!shipmentId) return null;

  const addr =
    typeof shipment?.shippingAddressSnapshot === 'object' && shipment?.shippingAddressSnapshot !== null
      ? shipment.shippingAddressSnapshot
      : {};
  const allowedNext = (NEXT_STATUS_OPTIONS[shipment?.status] || []).filter((status) => status !== 'DELIVERED');
  const canNdrOrPod = ['OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'DELIVERY_FAILED'].includes(shipment?.status);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex justify-end">
      <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-2xl border-l border-gray-200 p-6 space-y-6 animate-in slide-in-from-right duration-200">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-gray-100 pb-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-lg font-extrabold text-gray-900">
                {shipment ? shipment.shipmentNumber : 'Loading Shipment...'}
              </h3>
              {shipment && <ShipmentStatusBadge status={shipment.status} />}
            </div>
            {shipment && (
              <p className="text-xs text-gray-500 mt-1">
                AWB: <span className="font-mono font-bold text-gray-800">{shipment.awbNumber}</span> • Order #{shipment.orderId?.slice(0, 8)} •{' '}
                {shipment.partner?.name || 'Unassigned Carrier'}
              </p>
            )}
          </div>
          <button onClick={onClose} className="p-2 rounded-xl hover:bg-gray-100 text-gray-500 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {loading || !shipment ? (
          <div className="py-20 flex flex-col items-center justify-center text-gray-400">
            <Loader2 className="w-8 h-8 animate-spin text-[#b7004d] mb-2" />
            <p className="text-xs">Loading shipment dossier & tracking trail...</p>
          </div>
        ) : (
          <>
            {/* Quick Actions Bar */}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={handleGenerateLabel}
                disabled={busyAction === 'label'}
                className="rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                {busyAction === 'label' ? 'Generating PDF...' : 'Generate / Print 4×6 Label'}
              </Button>

              {canNdrOrPod && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowNdrForm((v) => !v);
                      setShowPodForm(false);
                    }}
                    className="rounded-xl text-xs border-amber-300 text-amber-800 hover:bg-amber-50 gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Log Failed Attempt (NDR)
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowPodForm((v) => !v);
                      setShowNdrForm(false);
                    }}
                    className="rounded-xl text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50 gap-1.5"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Record Proof of Delivery (POD)
                  </Button>
                </>
              )}
            </div>

            {/* Optional NDR Form */}
            {showNdrForm && (
              <form onSubmit={handleLogNdr} className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3">
                <h4 className="text-xs font-extrabold text-amber-900">Report Failed Delivery Attempt (NDR)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <select
                    value={ndrReason}
                    onChange={(e) => setNdrReason(e.target.value)}
                    className="h-9 text-xs rounded-xl border border-amber-300 bg-white px-2.5"
                  >
                    {NDR_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                  <Input
                    placeholder="Driver remarks (e.g. phone unreachable)"
                    value={ndrRemarks}
                    onChange={(e) => setNdrRemarks(e.target.value)}
                    className="h-9 text-xs bg-white rounded-xl"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setShowNdrForm(false)} className="text-xs">
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={busyAction === 'ndr'} className="bg-amber-600 hover:bg-amber-700 text-white text-xs rounded-xl">
                    {busyAction === 'ndr' ? 'Logging...' : 'Log NDR Attempt'}
                  </Button>
                </div>
              </form>
            )}

            {/* Optional POD Form */}
            {showPodForm && (
              <form onSubmit={handleSubmitPod} className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-3">
                <h4 className="text-xs font-extrabold text-emerald-900">Record Digital Proof of Delivery</h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <Input
                    required
                    placeholder="Receiver Name *"
                    value={receiverName}
                    onChange={(e) => setReceiverName(e.target.value)}
                    className="h-9 text-xs bg-white rounded-xl"
                  />
                  <select
                    value={receiverRelation}
                    onChange={(e) => setReceiverRelation(e.target.value)}
                    className="h-9 text-xs rounded-xl border border-emerald-300 bg-white px-2.5"
                  >
                    <option value="SELF">Self (Customer)</option>
                    <option value="FAMILY_MEMBER">Family Member</option>
                    <option value="NEIGHBOUR">Neighbour</option>
                    <option value="SECURITY">Security Desk</option>
                  </select>
                  <Input
                    placeholder="Receiver Phone"
                    value={receiverPhone}
                    onChange={(e) => setReceiverPhone(e.target.value)}
                    className="h-9 text-xs bg-white rounded-xl"
                  />
                </div>
                <Input
                  aria-label="Delivery OTP"
                  placeholder="Four-digit delivery OTP"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={4}
                  value={deliveryOtp}
                  onChange={(event) => setDeliveryOtp(event.target.value.replace(/\D/g, ''))}
                  className="h-9 text-xs bg-white rounded-xl"
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setShowPodForm(false)} className="text-xs">
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={busyAction === 'pod'} className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs rounded-xl">
                    {busyAction === 'pod' ? 'Saving POD...' : 'Confirm Delivered'}
                  </Button>
                </div>
              </form>
            )}

            {/* Key Summary Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-1.5">
                <span className="text-[11px] font-bold text-gray-500 flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#b7004d]" /> CONSIGNEE & DESTINATION
                </span>
                <p className="text-sm font-bold text-gray-900">{addr.fullName || addr.name || 'Customer'}</p>
                <p className="text-xs text-gray-600 leading-relaxed">
                  {[addr.addressLine1 || addr.address, addr.city, addr.state, addr.pincode || addr.pin].filter(Boolean).join(', ')}
                </p>
                <p className="text-xs font-semibold text-gray-700">
                  {shipment.paymentMethod === 'COD' ? `COD Collectible: ₹${shipment.codAmount}` : 'PREPAID'}
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-1.5">
                <span className="text-[11px] font-bold text-gray-500 flex items-center gap-1">
                  <Package className="w-3.5 h-3.5 text-indigo-600" /> ORIGIN HUB & WEIGHTS
                </span>
                <p className="text-sm font-bold text-gray-900">{shipment.warehouse?.name}</p>
                <p className="text-xs text-gray-600">
                  {shipment.warehouse?.city}, {shipment.warehouse?.state} - {shipment.warehouse?.pincode}
                </p>
                <p className="text-xs text-gray-700">
                  Billable: <strong>{shipment.billableWeightKg} kg</strong> (Dead: {shipment.deadWeightKg}kg • Vol: {shipment.volumetricWeightKg}kg) •{' '}
                  <strong className="text-[#b7004d]">Est. Freight ₹{shipment.estimatedShippingCost}</strong>
                </p>
              </div>
            </div>

            {/* State Machine Transition Form */}
            {allowedNext.length > 0 && (
              <form onSubmit={handleStatusUpdate} className="p-4 rounded-2xl border border-indigo-100 bg-indigo-50/40 space-y-3">
                <h4 className="text-xs font-extrabold text-gray-800 flex items-center gap-1.5">
                  <Truck className="w-4 h-4 text-indigo-600" /> Advance Shipment Lifecycle State
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <select
                    value={nextStatus}
                    onChange={(e) => setNextStatus(e.target.value)}
                    className="h-9 text-xs font-bold border border-gray-300 rounded-xl px-2.5 bg-white"
                  >
                    {allowedNext.map((st) => (
                      <option key={st} value={st}>
                        {st.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                  <Input
                    placeholder="Hub / Scan Location"
                    value={locationNote}
                    onChange={(e) => setLocationNote(e.target.value)}
                    className="h-9 text-xs bg-white rounded-xl"
                  />
                  <Input
                    placeholder="Scan Remarks (Optional)"
                    value={remarksNote}
                    onChange={(e) => setRemarksNote(e.target.value)}
                    className="h-9 text-xs bg-white rounded-xl"
                  />
                </div>
                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={busyAction === 'status'} className="rounded-xl text-xs bg-indigo-600 hover:bg-indigo-700 text-white">
                    {busyAction === 'status' ? 'Updating...' : 'Apply State Transition'}
                  </Button>
                </div>
              </form>
            )}

            {/* Stored Documents */}
            {Array.isArray(shipment.documents) && shipment.documents.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-extrabold text-gray-800 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-[#b7004d]" /> Generated Shipping Documents
                </h4>
                <div className="space-y-2">
                  {shipment.documents.map((doc) => (
                    <div key={doc.id} className="flex items-center justify-between p-3 rounded-xl border border-gray-200 bg-white text-xs">
                      <div>
                        <span className="font-bold text-gray-800">{doc.documentType}</span>
                        <span className="text-gray-400 ml-2">({doc.fileSizeKb || 1} KB)</span>
                      </div>
                      <a
                        href={doc.fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-[#b7004d] hover:underline"
                      >
                        Open PDF <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Tracking Timeline */}
            <div className="space-y-3">
              <h4 className="text-xs font-extrabold text-gray-800 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-blue-600" /> Audit & Tracking Milestone Timeline
              </h4>
              <div className="space-y-3 pl-3 border-l-2 border-gray-200">
                {(shipment.trackingEvents || []).map((ev) => (
                  <div key={ev.id} className="relative pl-4">
                    <span className="absolute -left-[9px] top-1.5 w-3.5 h-3.5 rounded-full bg-[#b7004d] border-2 border-white shadow-xs" />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-gray-900">{ev.status.replace(/_/g, ' ')}</span>
                      <span className="text-[11px] text-gray-400">{new Date(ev.eventTime).toLocaleString('en-IN')}</span>
                    </div>
                    <p className="text-xs text-gray-600 mt-0.5">{ev.description}</p>
                    {ev.location && <p className="text-[11px] text-gray-400 mt-0.5">📍 {ev.location} ({ev.source})</p>}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
