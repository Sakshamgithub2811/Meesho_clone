import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import {
  Bike,
  UserPlus,
  CheckCircle2,
  XCircle,
  ClipboardList,
  IndianRupee,
  CheckSquare,
  Square,
  ShieldCheck,
} from 'lucide-react';
import ShipmentStatusBadge from './ShipmentStatusBadge';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

const KYC_BADGES = {
  APPROVED: 'bg-emerald-100 text-emerald-700',
  PENDING_APPROVAL: 'bg-amber-100 text-amber-800',
  REJECTED: 'bg-rose-100 text-rose-700',
  SUSPENDED: 'bg-gray-200 text-gray-700',
};

export default function RunsheetsRidersTab({
  riders = [],
  runsheets = [],
  shipments = [],
  warehouses = [],
  onRefresh,
}) {
  // Direct Add Rider modal state
  const [showAddRider, setShowAddRider] = useState(false);
  const [riderForm, setRiderForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    password: '',
    assignedWarehouseId: warehouses[0]?.id || '',
    vehicleType: 'TWO_WHEELER',
    vehicleNumber: '',
    drivingLicenseNo: '',
    aadhaarLast4: '',
    upiId: '',
  });
  const [creatingRider, setCreatingRider] = useState(false);

  // Approve self-registered rider warehouse selector map
  const [hubSelection, setHubSelection] = useState({});

  // Runsheet (DRS) creation state
  const [drsWarehouseId, setDrsWarehouseId] = useState(warehouses[0]?.id || '');
  const [drsRiderId, setDrsRiderId] = useState('');
  const [selectedShipIds, setSelectedShipIds] = useState([]);
  const [creatingDrs, setCreatingDrs] = useState(false);

  const approvedRiders = riders.filter((r) => r.kycStatus === 'APPROVED');
  const assignableShipments = shipments.filter((s) =>
    [
      'READY_FOR_DISPATCH',
      'PICKUP_SCHEDULED',
      'PICKED_UP',
      'IN_TRANSIT',
      'REACHED_DESTINATION_HUB',
      'DELIVERY_ATTEMPTED',
      'DELIVERY_FAILED',
    ].includes(s.status)
  );

  const handleCreateRider = async (e) => {
    e.preventDefault();
    const hubId = riderForm.assignedWarehouseId || warehouses[0]?.id;
    if (!hubId) {
      toast.error('Please select a Home Warehouse Hub');
      return;
    }
    try {
      setCreatingRider(true);
      const res = await logisticsApi.createRider({ ...riderForm, assignedWarehouseId: hubId });
      if (res.success) {
        toast.success(res.message);
        setShowAddRider(false);
        setRiderForm({
          fullName: '',
          email: '',
          phone: '',
          password: '',
          assignedWarehouseId: hubId,
          vehicleType: 'TWO_WHEELER',
          vehicleNumber: '',
          drivingLicenseNo: '',
          aadhaarLast4: '',
          upiId: '',
        });
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to add rider');
    } finally {
      setCreatingRider(false);
    }
  };

  const handleReviewKyc = async (rider, nextStatus) => {
    try {
      const assignedWarehouseId = hubSelection[rider.id] || rider.assignedWarehouseId || warehouses[0]?.id;
      const res = await logisticsApi.reviewRiderKyc(rider.id, {
        kycStatus: nextStatus,
        assignedWarehouseId: nextStatus === 'APPROVED' ? assignedWarehouseId : undefined,
        rejectionReason: nextStatus === 'REJECTED' ? 'KYC documents incomplete' : undefined,
      });
      if (res.success) {
        toast.success(res.message);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update Rider KYC');
    }
  };

  const toggleShipSelect = (id) => {
    setSelectedShipIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCreateRunsheet = async (e) => {
    e.preventDefault();
    const wId = drsWarehouseId || warehouses[0]?.id;
    const rId = drsRiderId || approvedRiders[0]?.id;
    if (!wId || !rId || selectedShipIds.length === 0) {
      toast.error('Select a Warehouse Hub, Approved Rider, and at least one Parcel.');
      return;
    }
    try {
      setCreatingDrs(true);
      const res = await logisticsApi.createRunsheet({
        warehouseId: wId,
        riderId: rId,
        shipmentIds: selectedShipIds,
      });
      if (res.success) {
        toast.success(res.message);
        setSelectedShipIds([]);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Runsheet creation failed');
    } finally {
      setCreatingDrs(false);
    }
  };

  const handleSettleRunsheet = async (rs) => {
    try {
      const res = await logisticsApi.settleRunsheet(rs.id, {
        settledAmount: rs.collectedCodAmount,
        notes: `EOD COD Cash verified at ${rs.warehouse?.name || 'Hub'}`,
      });
      if (res.success) {
        toast.success(res.message);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Settlement failed');
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. RIDER FLEET & DUAL ONBOARDING */}
      <Card className="border border-gray-100 shadow-xs">
        <CardHeader className="pb-3 flex flex-row items-center justify-between flex-wrap gap-3">
          <div>
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <Bike className="w-4 h-4 text-[#b7004d]" /> Courier Rider Fleet & KYC Approvals ({riders.length})
            </CardTitle>
            <p className="text-xs text-gray-500 mt-0.5">
              Onboard riders directly with login password or approve self-registered riders from /rider/register.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowAddRider((v) => !v)}
            className="rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
          >
            <UserPlus className="w-3.5 h-3.5" />
            {showAddRider ? 'Close Form' : 'Add Rider Directly'}
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {showAddRider && (
            <form onSubmit={handleCreateRider} className="p-4 rounded-2xl bg-pink-50/40 border border-pink-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Input required placeholder="Rider Full Name *" value={riderForm.fullName} onChange={(e) => setRiderForm({ ...riderForm, fullName: e.target.value })} className="h-9 text-xs bg-white rounded-xl" />
              <Input required type="email" placeholder="Login Email *" value={riderForm.email} onChange={(e) => setRiderForm({ ...riderForm, email: e.target.value })} className="h-9 text-xs bg-white rounded-xl" />
              <Input required placeholder="Mobile Number *" value={riderForm.phone} onChange={(e) => setRiderForm({ ...riderForm, phone: e.target.value })} className="h-9 text-xs bg-white rounded-xl" />
              <Input type="password" minLength={12} required placeholder="Initial password (12+ characters)" value={riderForm.password} onChange={(e) => setRiderForm({ ...riderForm, password: e.target.value })} className="h-9 text-xs bg-white rounded-xl font-mono" />
              <select
                value={riderForm.assignedWarehouseId || warehouses[0]?.id || ''}
                onChange={(e) => setRiderForm({ ...riderForm, assignedWarehouseId: e.target.value })}
                className="h-9 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>{w.name} ({w.city})</option>
                ))}
              </select>
              <select
                value={riderForm.vehicleType}
                onChange={(e) => setRiderForm({ ...riderForm, vehicleType: e.target.value })}
                className="h-9 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
              >
                <option value="TWO_WHEELER">Two Wheeler (Bike/Scooter)</option>
                <option value="ELECTRIC_SCOOTER">Electric Scooter</option>
                <option value="THREE_WHEELER">Three Wheeler EV</option>
                <option value="MINI_VAN">Mini Cargo Van</option>
              </select>
              <Input required placeholder="Vehicle Reg No (e.g. DL01AB1234) *" value={riderForm.vehicleNumber} onChange={(e) => setRiderForm({ ...riderForm, vehicleNumber: e.target.value })} className="h-9 text-xs bg-white rounded-xl uppercase" />
              <Input placeholder="Driving License No" value={riderForm.drivingLicenseNo} onChange={(e) => setRiderForm({ ...riderForm, drivingLicenseNo: e.target.value })} className="h-9 text-xs bg-white rounded-xl uppercase" />
              <div className="sm:col-span-2 lg:col-span-4 flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setShowAddRider(false)} className="rounded-xl text-xs">Cancel</Button>
                <Button type="submit" size="sm" disabled={creatingRider} className="rounded-xl text-xs bg-[#b7004d] text-white">
                  {creatingRider ? 'Creating...' : 'Save & Activate Rider'}
                </Button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase">
                  <th className="p-3">Rider & Code</th>
                  <th className="p-3">Vehicle & KYC</th>
                  <th className="p-3">Assigned Hub</th>
                  <th className="p-3">Cash / Deliveries</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {riders.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-gray-400">
                      No courier riders registered yet. Click "Add Rider Directly" or ask riders to sign up at /rider/register.
                    </td>
                  </tr>
                ) : (
                  riders.map((r) => (
                    <tr key={r.id} className="hover:bg-gray-50/60">
                      <td className="p-3">
                        <div className="font-bold text-gray-900 flex items-center gap-1.5">
                          {r.profile?.fullName || 'Rider'}
                          {r.isOnline && <span className="w-2 h-2 rounded-full bg-emerald-500" title="Online on shift" />}
                        </div>
                        <div className="text-[11px] text-[#b7004d] font-mono font-bold">{r.riderCode} • {r.onboardingSource === 'HUB_MANAGER' ? 'Hub Onboarded' : 'Self Signup'}</div>
                        <div className="text-[11px] text-gray-400">{r.profile?.phone} • {r.profile?.email}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-semibold text-gray-800">{r.vehicleType} • {r.vehicleNumber || '—'}</div>
                        <div className="text-[11px] text-gray-500">DL: {r.drivingLicenseNo || 'N/A'} {r.aadhaarLast4 ? `• Aadhar **${r.aadhaarLast4}` : ''}</div>
                      </td>
                      <td className="p-3">
                        {r.kycStatus === 'PENDING_APPROVAL' ? (
                          <select
                            value={hubSelection[r.id] || r.assignedWarehouseId || warehouses[0]?.id || ''}
                            onChange={(e) => setHubSelection({ ...hubSelection, [r.id]: e.target.value })}
                            className="h-8 text-xs border border-gray-300 rounded-lg px-2 bg-white"
                          >
                            {warehouses.map((w) => (
                              <option key={w.id} value={w.id}>{w.name}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-gray-700 font-medium">{r.assignedWarehouse?.name || 'Unassigned'}</span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-gray-900">COD Held: ₹{r.cashInHand} / ₹{r.cashLimit}</div>
                        <div className="text-[11px] text-gray-500">{r.totalDeliveries} delivered • Earned ₹{r.totalEarnings}</div>
                      </td>
                      <td className="p-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${KYC_BADGES[r.kycStatus] || 'bg-gray-100'}`}>
                          {r.kycStatus.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="p-3 text-right">
                        {r.kycStatus === 'PENDING_APPROVAL' ? (
                          <div className="flex justify-end gap-1.5">
                            <Button type="button" size="sm" onClick={() => handleReviewKyc(r, 'APPROVED')} className="h-7 px-2.5 text-[11px] rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Approve
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => handleReviewKyc(r, 'REJECTED')} className="h-7 px-2.5 text-[11px] rounded-lg border-rose-300 text-rose-700 gap-1">
                              <XCircle className="w-3 h-3" /> Reject
                            </Button>
                          </div>
                        ) : r.kycStatus === 'APPROVED' ? (
                          <Button type="button" size="sm" variant="outline" onClick={() => handleReviewKyc(r, 'SUSPENDED')} className="h-7 px-2.5 text-[11px] rounded-lg text-gray-600">
                            Suspend
                          </Button>
                        ) : (
                          <Button type="button" size="sm" variant="outline" onClick={() => handleReviewKyc(r, 'APPROVED')} className="h-7 px-2.5 text-[11px] rounded-lg text-emerald-700">
                            Reactivate
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* 2. CREATE DELIVERY RUNSHEET (DRS) & ASSIGN RIDER */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-indigo-600" /> Assign Parcels & Create Delivery Runsheet (DRS)
            </CardTitle>
            <p className="text-xs text-gray-500">
              Creates a 4-digit mandatory Delivery OTP per parcel and dispatches them to the selected courier rider.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleCreateRunsheet} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Dispatch Hub</label>
                  <select
                    value={drsWarehouseId || warehouses[0]?.id || ''}
                    onChange={(e) => setDrsWarehouseId(e.target.value)}
                    className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
                  >
                    {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Select Approved Rider</label>
                  <select
                    value={drsRiderId || approvedRiders[0]?.id || ''}
                    onChange={(e) => setDrsRiderId(e.target.value)}
                    className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
                  >
                    {approvedRiders.length === 0 ? (
                      <option value="">No approved riders available</option>
                    ) : (
                      approvedRiders.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.profile?.fullName} ({r.riderCode}) {r.isOnline ? '🟢' : ''}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div className="border border-gray-200 rounded-2xl max-h-60 overflow-y-auto divide-y divide-gray-100">
                {assignableShipments.length === 0 ? (
                  <p className="p-6 text-center text-xs text-gray-400">
                    No parcels awaiting last-mile rider assignment right now.
                  </p>
                ) : (
                  assignableShipments.map((s) => {
                    const checked = selectedShipIds.includes(s.id);
                    const addr = typeof s.shippingAddressSnapshot === 'object' && s.shippingAddressSnapshot !== null ? s.shippingAddressSnapshot : {};
                    return (
                      <div
                        key={s.id}
                        onClick={() => toggleShipSelect(s.id)}
                        className={`p-3 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-gray-50 ${checked ? 'bg-indigo-50/40' : ''}`}
                      >
                        <div className="flex items-center gap-2.5">
                          {checked ? <CheckSquare className="w-4 h-4 text-indigo-600" /> : <Square className="w-4 h-4 text-gray-400" />}
                          <div>
                            <div className="font-bold text-gray-900">{s.awbNumber} • {addr.city || 'City'} ({addr.pincode || ''})</div>
                            <div className="text-[11px] text-gray-500">{s.paymentMethod === 'COD' ? `COD ₹${s.codAmount}` : 'PREPAID'}</div>
                          </div>
                        </div>
                        <ShipmentStatusBadge status={s.status} />
                      </div>
                    );
                  })
                )}
              </div>

              <Button
                type="submit"
                disabled={creatingDrs || approvedRiders.length === 0 || selectedShipIds.length === 0}
                className="w-full h-9 rounded-xl text-xs bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                {creatingDrs ? 'Assigning & Generating OTPs...' : `Assign ${selectedShipIds.length} Parcel(s) & Start Runsheet`}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* 3. ACTIVE RUNSHEETS & EOD COD CASH SETTLEMENT */}
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <IndianRupee className="w-4 h-4 text-emerald-600" /> Delivery Runsheets & EOD COD Cash Settlement ({runsheets.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 max-h-96 overflow-y-auto">
            {runsheets.length === 0 ? (
              <p className="text-xs text-gray-400 py-8 text-center">No Delivery Runsheets created yet.</p>
            ) : (
              runsheets.map((rs) => (
                <div key={rs.id} className="p-3.5 rounded-2xl border border-gray-200 bg-gray-50/60 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-gray-900">{rs.runsheetNumber}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        rs.status === 'CLOSED_SETTLED'
                          ? 'bg-emerald-100 text-emerald-700'
                          : rs.status === 'PENDING_SETTLEMENT'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-blue-100 text-blue-700'
                      }`}
                    >
                      {rs.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="text-[11px] text-gray-600">
                    Rider: <strong>{rs.rider?.profile?.fullName}</strong> ({rs.rider?.riderCode}) • {rs.warehouse?.name}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-gray-700 pt-1 border-t border-gray-200">
                    <span>
                      Delivered: <strong>{rs.deliveredCount}/{rs.totalShipments}</strong> • Failed: <strong>{rs.failedCount}</strong>
                    </span>
                    <span>
                      Collected COD: <strong className="text-emerald-700">₹{rs.collectedCodAmount}</strong> / ₹{rs.expectedCodAmount}
                    </span>
                  </div>
                  {rs.status === 'PENDING_SETTLEMENT' && rs.pendingCount === 0 && (
                    <div className="flex justify-end pt-1">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handleSettleRunsheet(rs)}
                        className="h-7 px-3 rounded-lg text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" /> Verify Cash & Settle DRS
                      </Button>
                    </div>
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
