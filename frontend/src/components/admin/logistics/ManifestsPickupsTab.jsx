import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { FileStack, CalendarClock, ExternalLink, CheckCircle2 } from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

export default function ManifestsPickupsTab({
  manifests = [],
  pickups = [],
  warehouses = [],
  partners = [],
  onRefresh,
}) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id || '');
  const [partnerId, setPartnerId] = useState(partners[0]?.id || '');
  const [scheduledDate, setScheduledDate] = useState(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [pickupSlot, setPickupSlot] = useState('14:00 - 18:00');
  const [expectedPackageCount, setExpectedPackageCount] = useState('5');
  const [submitting, setSubmitting] = useState(false);

  const handleSchedulePickup = async (e) => {
    e.preventDefault();
    const wId = warehouseId || warehouses[0]?.id;
    const pId = partnerId || partners[0]?.id;
    if (!wId || !pId) {
      toast.error('Select a warehouse and courier partner.');
      return;
    }
    try {
      setSubmitting(true);
      const res = await logisticsApi.schedulePickup({
        warehouseId: wId,
        partnerId: pId,
        scheduledDate,
        pickupSlot,
        expectedPackageCount,
      });
      if (res.success) {
        toast.success(`Pickup ${res.data.pickupRequestNumber} scheduled!`);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to schedule pickup');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkPickupCompleted = async (pickupId, expectedCount) => {
    try {
      const res = await logisticsApi.updatePickupStatus(pickupId, {
        status: 'COMPLETED',
        actualPickedCount: expectedCount,
      });
      if (res.success) {
        toast.success('Pickup marked as COMPLETED');
        onRefresh?.();
      }
    } catch (err) {
      toast.error('Failed to update pickup status');
    }
  };

  return (
    <div className="space-y-6">
      {/* Schedule Pickup Form */}
      <Card className="border border-gray-100 shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-extrabold flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-[#b7004d]" /> Schedule Courier Hub Pickup
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSchedulePickup} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div>
              <label className="text-[11px] font-bold text-gray-600">Origin Hub</label>
              <select
                value={warehouseId || warehouses[0]?.id || ''}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Courier Partner</label>
              <select
                value={partnerId || partners[0]?.id || ''}
                onChange={(e) => setPartnerId(e.target.value)}
                className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
              >
                {partners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Pickup Date</label>
              <Input type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} className="h-9 mt-1 text-xs rounded-xl" />
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Time Slot</label>
              <select
                value={pickupSlot}
                onChange={(e) => setPickupSlot(e.target.value)}
                className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
              >
                <option value="10:00 - 14:00">Morning (10 AM - 2 PM)</option>
                <option value="14:00 - 18:00">Afternoon (2 PM - 6 PM)</option>
                <option value="18:00 - 21:00">Evening (6 PM - 9 PM)</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600">Expected Parcels</label>
              <Input
                type="number"
                min="1"
                value={expectedPackageCount}
                onChange={(e) => setExpectedPackageCount(e.target.value)}
                className="h-9 mt-1 text-xs rounded-xl"
              />
            </div>
            <Button type="submit" disabled={submitting} className="h-9 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white">
              {submitting ? 'Scheduling...' : 'Schedule Pickup'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Dispatch Handover Manifests */}
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <FileStack className="w-4 h-4 text-indigo-600" /> Dispatch Handover Manifests ({manifests.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {manifests.length === 0 ? (
              <p className="text-xs text-gray-400 py-8 text-center">
                No manifests generated yet. Select shipments in the Shipments tab and click "Generate Handover Manifest PDF".
              </p>
            ) : (
              manifests.map((m) => {
                const doc = m.documents?.[0];
                return (
                  <div key={m.id} className="p-3.5 rounded-2xl border border-gray-100 bg-gray-50/70 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-extrabold text-gray-900">{m.manifestNumber}</div>
                      <div className="text-[11px] text-gray-600">
                        {m.partner?.name} • {m.warehouse?.name}
                      </div>
                      <div className="text-[11px] text-gray-500 mt-0.5">
                        {m.totalShipments} parcels • {m.totalWeightKg} kg • {new Date(m.createdAt).toLocaleDateString('en-IN')}
                      </div>
                    </div>
                    {doc?.fileUrl && (
                      <a
                        href={doc.fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-gray-200 text-xs font-bold text-[#b7004d] hover:bg-pink-50"
                      >
                        Manifest PDF <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Pickup Requests */}
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-emerald-600" /> Courier Pickup Schedule ({pickups.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {pickups.length === 0 ? (
              <p className="text-xs text-gray-400 py-8 text-center">No courier pickups scheduled yet.</p>
            ) : (
              pickups.map((p) => (
                <div key={p.id} className="p-3.5 rounded-2xl border border-gray-100 bg-gray-50/70 flex items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-extrabold text-gray-900">{p.pickupRequestNumber}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          p.status === 'COMPLETED' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-gray-600 mt-0.5">
                      {p.partner?.name} • {p.warehouse?.name}
                    </div>
                    <div className="text-[11px] text-gray-500">
                      {new Date(p.scheduledDate).toLocaleDateString('en-IN')} ({p.pickupSlot}) • {p.expectedPackageCount} expected parcels
                    </div>
                  </div>
                  {p.status !== 'COMPLETED' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleMarkPickupCompleted(p.id, p.expectedPackageCount)}
                      className="rounded-xl text-[11px] h-7 gap-1 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                    >
                      <CheckCircle2 className="w-3 h-3" /> Complete
                    </Button>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
