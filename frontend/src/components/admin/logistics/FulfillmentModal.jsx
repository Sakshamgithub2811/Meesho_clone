import React, { useState, useEffect } from 'react';
import { X, Package, Truck, Zap, CheckCircle2, Sparkles, Loader2 } from 'lucide-react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

export default function FulfillmentModal({ order, warehouses = [], partners = [], onClose, onCreated }) {
  const activeWarehouses = warehouses.filter((w) => w.isActive);
  const [warehouseId, setWarehouseId] = useState(activeWarehouses[0]?.id || '');
  const [partnerId, setPartnerId] = useState(partners[0]?.id || '');
  const [shippingMode, setShippingMode] = useState('SURFACE');
  const [weightKg, setWeightKg] = useState('0.5');
  const [lengthCm, setLengthCm] = useState('22');
  const [widthCm, setWidthCm] = useState('16');
  const [heightCm, setHeightCm] = useState('8');

  const [quotesData, setQuotesData] = useState(null);
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const addr = typeof order?.shippingAddress === 'object' && order?.shippingAddress !== null ? order.shippingAddress : {};
  const destPincode = addr.pincode || addr.pin || '110001';

  useEffect(() => {
    if (!warehouseId && activeWarehouses.length > 0) {
      setWarehouseId(activeWarehouses[0].id);
    }
  }, [activeWarehouses, warehouseId]);

  useEffect(() => {
    const fetchQuotes = async () => {
      const wh = warehouses.find((w) => w.id === warehouseId);
      if (!wh || !destPincode) return;
      try {
        setLoadingQuotes(true);
        const res = await logisticsApi.calculateRates({
          originPincode: wh.pincode,
          destPincode,
          weightKg: Number(weightKg) || 0.5,
          dimensionsCm: {
            length: Number(lengthCm) || 20,
            width: Number(widthCm) || 15,
            height: Number(heightCm) || 10,
          },
          paymentMethod: order?.paymentMethod || 'COD',
          orderAmount: order?.totalAmount || 0,
        });
        if (res.success && res.data) {
          setQuotesData(res.data);
          if (res.data.recommended?.partnerId) {
            setPartnerId(res.data.recommended.partnerId);
            setShippingMode(res.data.recommended.serviceType === 'AIR' ? 'AIR' : 'SURFACE');
          }
        }
      } catch (err) {
        console.warn('Quote lookup failed:', err.message);
      } finally {
        setLoadingQuotes(false);
      }
    };
    fetchQuotes();
  }, [warehouseId, weightKg, lengthCm, widthCm, heightCm, destPincode]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!warehouseId) {
      toast.error('Please select an origin warehouse');
      return;
    }
    try {
      setSubmitting(true);
      const res = await logisticsApi.createShipment({
        orderId: order.id,
        warehouseId,
        partnerId: partnerId || undefined,
        shippingMode,
        packages: [
          {
            boxType: 'MEDIUM_BOX',
            lengthCm: Number(lengthCm) || 20,
            widthCm: Number(widthCm) || 15,
            heightCm: Number(heightCm) || 10,
            weightKg: Number(weightKg) || 0.5,
          },
        ],
      });
      if (res.success) {
        toast.success(`Shipment ${res.data.shipmentNumber} created!`, {
          description: `AWB: ${res.data.awbNumber} assigned successfully.`,
        });
        onCreated?.(res.data);
        onClose();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to create shipment');
    } finally {
      setSubmitting(false);
    }
  };

  if (!order) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-gray-100 my-8 space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-pink-50 text-[#b7004d]">
              <Package className="w-5 h-5" />
            </span>
            <div>
              <h3 className="font-extrabold text-base text-gray-900">Dispatch & Fulfill Order</h3>
              <p className="text-xs text-gray-500">
                Order #{order.id.slice(0, 8)} • ₹{Number(order.totalAmount || 0).toLocaleString('en-IN')} ({order.paymentMethod}) • Dest PIN: {destPincode}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-700">Origin Fulfillment Hub</label>
              <select
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="w-full h-9 text-xs border border-gray-300 rounded-xl px-3 bg-white focus:ring-2 focus:ring-[#b7004d]"
                required
              >
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.city} - {w.pincode})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-700">Shipping Mode</label>
              <select
                value={shippingMode}
                onChange={(e) => setShippingMode(e.target.value)}
                className="w-full h-9 text-xs border border-gray-300 rounded-xl px-3 bg-white focus:ring-2 focus:ring-[#b7004d]"
              >
                <option value="SURFACE">Standard Surface</option>
                <option value="AIR">Air Express Priority</option>
                <option value="HYPERLOCAL">Hyperlocal / Same-Day</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-3 bg-gray-50 p-3 rounded-2xl border border-gray-100">
            <div>
              <label className="text-[11px] font-bold text-gray-600">Dead Wt (kg)</label>
              <Input type="number" step="0.1" min="0.1" value={weightKg} onChange={(e) => setWeightKg(e.target.value)} className="h-8 text-xs mt-1 bg-white" />
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Length (cm)</label>
              <Input type="number" min="1" value={lengthCm} onChange={(e) => setLengthCm(e.target.value)} className="h-8 text-xs mt-1 bg-white" />
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Width (cm)</label>
              <Input type="number" min="1" value={widthCm} onChange={(e) => setWidthCm(e.target.value)} className="h-8 text-xs mt-1 bg-white" />
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Height (cm)</label>
              <Input type="number" min="1" value={heightCm} onChange={(e) => setHeightCm(e.target.value)} className="h-8 text-xs mt-1 bg-white" />
            </div>
          </div>

          {/* Live Multi-Courier Quotes */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-700 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#b7004d]" />
                Courier Rate Recommendations {quotesData ? `(${quotesData.zoneLabel} • Billable: ${quotesData.billableWeightKg}kg)` : ''}
              </span>
              {loadingQuotes && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#b7004d]" />}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-52 overflow-y-auto pr-1">
              {(quotesData?.allQuotes || []).map((q) => {
                const isSelected = partnerId === q.partnerId;
                const isCheapest = quotesData?.cheapest?.partnerId === q.partnerId;
                const isFastest = quotesData?.fastest?.partnerId === q.partnerId;
                return (
                  <button
                    key={q.partnerId}
                    type="button"
                    onClick={() => {
                      setPartnerId(q.partnerId);
                      setShippingMode(q.serviceType === 'AIR' ? 'AIR' : q.serviceType === 'HYPERLOCAL' ? 'HYPERLOCAL' : 'SURFACE');
                    }}
                    className={`text-left p-3 rounded-2xl border transition-all cursor-pointer ${
                      isSelected ? 'border-[#b7004d] bg-pink-50/50 ring-2 ring-[#b7004d]/20' : 'border-gray-200 hover:border-gray-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-gray-900 truncate">{q.partnerName}</span>
                      <span className="text-sm font-black text-[#b7004d]">₹{q.totalCost}</span>
                    </div>
                    <div className="flex items-center justify-between mt-1.5 text-[11px] text-gray-500">
                      <span>{q.serviceType} • ETA {q.expectedSlaDays}d</span>
                      <div className="flex gap-1">
                        {isCheapest && <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold text-[10px]">CHEAPEST</span>}
                        {isFastest && <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-bold text-[10px]">FASTEST</span>}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-gray-100">
            <Button type="button" variant="outline" onClick={onClose} className="rounded-xl text-xs">
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              className="rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
            >
              {submitting ? 'Creating Shipment...' : 'Generate AWB & Dispatch'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
