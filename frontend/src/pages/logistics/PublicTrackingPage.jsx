import { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Truck, Search, KeyRound, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { logisticsApi } from '../../services/logisticsApiService';
import ShipmentStatusBadge from '../../components/admin/logistics/ShipmentStatusBadge';
import { toast } from 'sonner';

export default function PublicTrackingPage() {
  const { awb: routeAwb } = useParams();
  const navigate = useNavigate();

  const [awbInput, setAwbInput] = useState(routeAwb || '');
  const [phoneLast4, setPhoneLast4] = useState('');
  const [tracking, setTracking] = useState(null);
  const [loading, setLoading] = useState(false);

  const fetchTracking = async (targetAwb, verifyLast4) => {
    if (!targetAwb || !targetAwb.trim()) return;
    try {
      setLoading(true);
      const res = await logisticsApi.publicTrackByAwb(targetAwb.trim(), verifyLast4);
      if (res.success) {
        setTracking(res.data);
      }
    } catch (err) {
      setTracking(null);
      toast.error(err.response?.data?.message || 'Shipment not found for that AWB');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (routeAwb) {
      Promise.resolve().then(() => {
        setAwbInput(routeAwb);
        fetchTracking(routeAwb, '');
      });
    }
  }, [routeAwb]);

  const handleSearch = (e) => {
    e.preventDefault();
    if (!awbInput.trim()) return;
    navigate(`/track/${encodeURIComponent(awbInput.trim())}`);
    fetchTracking(awbInput.trim(), phoneLast4);
  };

  const handleUnlockOtp = (e) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(phoneLast4.trim())) {
      toast.error('Enter the last 4 digits of your registered mobile number.');
      return;
    }
    fetchTracking(tracking?.awbNumber || awbInput, phoneLast4.trim());
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <header className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-pink-50 text-[#b7004d]">
            <Truck className="w-5 h-5" />
          </div>
          <div>
            <span className="font-black text-base text-gray-900">MShoppy Express</span>
            <span className="text-xs text-gray-500 block">Real-Time Shipment & Delivery OTP Tracker</span>
          </div>
        </Link>
        <div className="flex gap-3 text-xs font-bold">
          <Link to="/rider/login" className="text-gray-600 hover:text-[#b7004d]">Rider Portal</Link>
          <Link to="/logistics/login" className="text-gray-600 hover:text-[#b7004d]">Hub Login</Link>
        </div>
      </header>

      <main className="max-w-3xl w-full mx-auto p-6 space-y-6">
        <Card className="border border-gray-200 shadow-xs">
          <CardContent className="p-6 space-y-3">
            <h1 className="text-lg font-extrabold text-gray-900">Track Your Order by AWB or Shipment ID</h1>
            <form onSubmit={handleSearch} className="flex gap-2">
              <Input
                value={awbInput}
                onChange={(e) => setAwbInput(e.target.value)}
                placeholder="Enter AWB (e.g. DEL821285561) or SHP-..."
                className="h-11 rounded-xl flex-1 text-sm font-mono"
              />
              <Button type="submit" disabled={loading} className="h-11 px-6 rounded-xl bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5">
                <Search className="w-4 h-4" /> Track
              </Button>
            </form>
          </CardContent>
        </Card>

        {tracking && (
          <div className="space-y-5">
            <Card className="border border-gray-200 shadow-xs">
              <CardContent className="p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
                  <div>
                    <div className="text-xs text-gray-500">AWB: <strong className="font-mono text-gray-900">{tracking.awbNumber}</strong> • {tracking.shipmentNumber}</div>
                    <h2 className="text-base font-extrabold text-gray-900 mt-1">
                      {tracking.partner?.name || 'MShoppy Velocity'} ({tracking.shippingMode})
                    </h2>
                    <p className="text-xs text-gray-500">
                      Origin: {tracking.originHub?.city} ➔ Destination: {tracking.destinationSummary?.city} ({tracking.destinationSummary?.pincode})
                    </p>
                  </div>
                  <div className="text-right space-y-1">
                    <ShipmentStatusBadge status={tracking.status} />
                    <div className="text-xs font-bold text-gray-700">
                      {tracking.paymentMethod === 'COD' ? `Cash on Delivery: ₹${tracking.codAmount}` : 'Prepaid'}
                    </div>
                  </div>
                </div>

                {/* Delivery OTP Section (When OUT_FOR_DELIVERY) */}
                {tracking.status === 'OUT_FOR_DELIVERY' && (
                  <div className="p-4 rounded-2xl bg-pink-50 border border-pink-200 space-y-2.5">
                    <div className="flex items-center gap-2 text-xs font-extrabold text-[#b7004d]">
                      <KeyRound className="w-4 h-4" />
                      4-Digit Delivery OTP Required at Doorstep
                    </div>
                    {tracking.deliveryOtp ? (
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="text-xs text-gray-700">
                          Share this code ONLY with Delivery Rider <strong>{tracking.riderName || ''}</strong> upon receiving your parcel:
                        </span>
                        <span className="px-4 py-1.5 rounded-xl bg-[#b7004d] text-white font-mono text-lg font-black tracking-[0.4em]">
                          {tracking.deliveryOtp}
                        </span>
                      </div>
                    ) : (
                      <form onSubmit={handleUnlockOtp} className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs text-gray-700">Verify last 4 digits of your phone ({tracking.destinationSummary?.maskedPhone}):</span>
                        <Input
                          maxLength={4}
                          value={phoneLast4}
                          onChange={(e) => setPhoneLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                          placeholder="Last 4 digits"
                          className="h-9 w-32 text-xs font-mono bg-white rounded-xl"
                        />
                        <Button type="submit" size="sm" className="h-9 rounded-xl text-xs bg-[#b7004d] text-white">
                          View My OTP
                        </Button>
                      </form>
                    )}
                  </div>
                )}

                {tracking.proofOfDelivery && (
                  <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-xs text-emerald-900">
                    <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                    <span>
                      Delivered to <strong>{tracking.proofOfDelivery.receiverName}</strong> ({tracking.proofOfDelivery.receiverRelation}) • OTP Verified ✅
                    </span>
                  </div>
                )}

                {/* Tracking Timeline */}
                <div className="space-y-3 pt-2">
                  <h3 className="text-xs font-extrabold text-gray-700 uppercase">Shipment Journey</h3>
                  <div className="space-y-3 pl-3 border-l-2 border-pink-200">
                    {(tracking.trackingEvents || []).map((ev, idx) => (
                      <div key={idx} className="relative pl-4">
                        <span className="absolute -left-[9px] top-1 w-3.5 h-3.5 rounded-full bg-[#b7004d] border-2 border-white" />
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-gray-900">{ev.status.replace(/_/g, ' ')}</span>
                          <span className="text-[11px] text-gray-400">{new Date(ev.eventTime).toLocaleString('en-IN')}</span>
                        </div>
                        <p className="text-xs text-gray-600">{ev.description}</p>
                        {ev.location && <p className="text-[11px] text-gray-400">📍 {ev.location}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}
