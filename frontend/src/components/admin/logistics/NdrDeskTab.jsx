import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { AlertTriangle, RotateCcw, CalendarCheck, CheckCircle2 } from 'lucide-react';
import ShipmentStatusBadge from './ShipmentStatusBadge';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

export default function NdrDeskTab({ attempts = [], onRefresh, onOpenShipment }) {
  const [busyId, setBusyId] = useState(null);

  const handleResolve = async (attempt, customerAction) => {
    try {
      setBusyId(attempt.id);
      const res = await logisticsApi.resolveNdr({
        attemptId: attempt.id,
        shipmentId: attempt.shipmentId,
        customerAction,
        rescheduledDate:
          customerAction === 'RESCHEDULE_ACCEPTED'
            ? new Date(Date.now() + 86400000).toISOString()
            : undefined,
        remarks:
          customerAction === 'RETURN_CONFIRMED'
            ? 'RTO approved by Admin NDR Desk'
            : 'Customer confirmed tomorrow delivery slot',
      });
      if (res.success) {
        toast.success(res.message);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="border border-gray-100 shadow-xs">
      <CardHeader className="pb-3 flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-sm font-extrabold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" /> Non-Delivery Report (NDR) Exception Desk ({attempts.length})
          </CardTitle>
          <p className="text-xs text-gray-500 mt-0.5">
            Resolve failed doorstep delivery attempts via re-attempt scheduling or RTO escalation (auto-RTO triggers on Attempt 3/3).
          </p>
        </div>
      </CardHeader>
      <CardContent className="p-0 overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase">
              <th className="p-3.5">Shipment / AWB</th>
              <th className="p-3.5">Attempt #</th>
              <th className="p-3.5">Failure Reason & Remarks</th>
              <th className="p-3.5">Shipment Status</th>
              <th className="p-3.5">Resolution</th>
              <th className="p-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 text-xs">
            {attempts.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-10 text-center text-gray-400">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-400" />
                  Zero NDR exceptions! All active deliveries are progressing smoothly.
                </td>
              </tr>
            ) : (
              attempts.map((a) => {
                const isResolved = Boolean(a.customerAction);
                return (
                  <tr key={a.id} className="hover:bg-gray-50/60">
                    <td className="p-3.5">
                      <button
                        type="button"
                        onClick={() => onOpenShipment?.(a.shipmentId)}
                        className="font-bold text-[#b7004d] hover:underline cursor-pointer"
                      >
                        {a.shipment?.shipmentNumber || a.shipmentId.slice(0, 8)}
                      </button>
                      <div className="text-[11px] font-mono text-gray-500">{a.shipment?.awbNumber}</div>
                    </td>
                    <td className="p-3.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                          a.attemptNumber >= 3 ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        Attempt {a.attemptNumber}/3
                      </span>
                    </td>
                    <td className="p-3.5">
                      <div className="font-bold text-gray-800">{a.reasonCode.replace(/_/g, ' ')}</div>
                      <div className="text-[11px] text-gray-500">{a.driverRemarks || '—'}</div>
                    </td>
                    <td className="p-3.5">
                      <ShipmentStatusBadge status={a.shipment?.status} />
                    </td>
                    <td className="p-3.5">
                      {isResolved ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[11px]">
                          {a.customerAction.replace(/_/g, ' ')}
                        </span>
                      ) : (
                        <span className="text-[11px] text-amber-700 font-semibold">Pending Action</span>
                      )}
                    </td>
                    <td className="p-3.5 text-right">
                      {!isResolved && a.shipment?.status === 'DELIVERY_ATTEMPTED' ? (
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyId === a.id}
                            onClick={() => handleResolve(a, 'RESCHEDULE_ACCEPTED')}
                            className="h-7 px-2.5 rounded-lg text-[11px] bg-indigo-600 hover:bg-indigo-700 text-white gap-1"
                          >
                            <CalendarCheck className="w-3 h-3" /> Re-Attempt
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === a.id}
                            onClick={() => handleResolve(a, 'RETURN_CONFIRMED')}
                            className="h-7 px-2.5 rounded-lg text-[11px] border-rose-300 text-rose-700 hover:bg-rose-50 gap-1"
                          >
                            <RotateCcw className="w-3 h-3" /> Trigger RTO
                          </Button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-gray-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
