import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import {
  Truck,
  Plus,
  Pencil,
  Trash2,
  Power,
  RefreshCw,
  Search,
  AlertCircle,
  X,
} from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import { buildFleetVehiclePayload } from '../../../utils/logisticsUiHelpers';
import { toast } from 'sonner';

const VEHICLE_TYPES = ['TWO_WHEELER', 'THREE_WHEELER', 'MINI_TRUCK', 'HEAVY_VAN'];
const FUEL_TYPES = ['ELECTRIC', 'PETROL', 'DIESEL', 'CNG'];
const VEHICLE_STATUSES = ['AVAILABLE', 'ON_TRIP', 'MAINTENANCE', 'INACTIVE'];

const STATUS_BADGE = {
  AVAILABLE: 'bg-emerald-100 text-emerald-700',
  ON_TRIP: 'bg-blue-100 text-blue-700',
  MAINTENANCE: 'bg-amber-100 text-amber-800',
  INACTIVE: 'bg-gray-200 text-gray-700',
};

const EMPTY_FORM = {
  vehicleNumber: '',
  vehicleType: 'TWO_WHEELER',
  capacityWeightKg: '50',
  capacityVolumeCbm: '0.5',
  fuelType: 'ELECTRIC',
  assignedWarehouseId: '',
  assignedRiderId: '',
  status: 'AVAILABLE',
};

export default function FleetVehiclesTab({ warehouses = [], riders = [], onRefresh }) {
  const [vehicles, setVehicles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');

  // Create / Edit Modal
  const [showModal, setShowModal] = useState(false);
  const [editingVehicle, setEditingVehicle] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const loadVehicles = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const res = await logisticsApi.getFleetVehicles({
        warehouseId: warehouseFilter !== 'ALL' ? warehouseFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        vehicleType: typeFilter !== 'ALL' ? typeFilter : undefined,
        search: searchTerm.trim() || undefined,
      });
      if (res?.success) {
        setVehicles(res.data || []);
      } else {
        setError(res?.message || 'Failed to load fleet vehicles.');
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to load fleet vehicles.');
    } finally {
      setLoading(false);
    }
  }, [warehouseFilter, statusFilter, typeFilter, searchTerm]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadVehicles();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadVehicles]);

  const openCreateModal = () => {
    setEditingVehicle(null);
    setForm({
      ...EMPTY_FORM,
      assignedWarehouseId: warehouses[0]?.id || '',
    });
    setShowModal(true);
  };

  const openEditModal = (v) => {
    setEditingVehicle(v);
    setForm({
      vehicleNumber: v.vehicleNumber || '',
      vehicleType: v.vehicleType || 'TWO_WHEELER',
      capacityWeightKg: String(v.capacityWeightKg ?? 50),
      capacityVolumeCbm: String(v.capacityVolumeCbm ?? 0.5),
      fuelType: v.fuelType || 'ELECTRIC',
      assignedWarehouseId: v.assignedWarehouseId || '',
      assignedRiderId: v.assignedRiderId || '',
      status: v.status || 'AVAILABLE',
    });
    setShowModal(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const payload = buildFleetVehiclePayload(form);
      setSubmitting(true);
      if (editingVehicle) {
        const res = await logisticsApi.updateFleetVehicle(editingVehicle.id, payload);
        if (res?.success) {
          toast.success(res.message || 'Fleet vehicle updated.');
          setShowModal(false);
          await loadVehicles();
          onRefresh?.();
        }
      } else {
        const res = await logisticsApi.createFleetVehicle(payload);
        if (res?.success) {
          toast.success(res.message || 'Fleet vehicle registered.');
          setShowModal(false);
          await loadVehicles();
          onRefresh?.();
        }
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to save vehicle');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (v) => {
    const nextStatus = v.status === 'INACTIVE' ? 'AVAILABLE' : 'INACTIVE';
    try {
      setBusyId(`toggle:${v.id}`);
      const res = await logisticsApi.toggleFleetVehicleStatus(v.id, nextStatus);
      if (res?.success) {
        toast.success(res.message || `Vehicle ${v.vehicleNumber} marked ${nextStatus}.`);
        await loadVehicles();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to update status');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteVehicle = async (v) => {
    try {
      setBusyId(`delete:${v.id}`);
      const res = await logisticsApi.deleteFleetVehicle(v.id);
      if (res?.success) {
        toast.success(res.message || `Vehicle ${v.vehicleNumber} removed.`);
        await loadVehicles();
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Unable to delete vehicle');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter & Actions Bar */}
      <Card className="border border-gray-100 shadow-xs">
        <CardContent className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 flex-1">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search reg no., type, fuel..."
                className="pl-9 min-h-[44px] text-xs rounded-xl bg-gray-50/50"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by Status"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              <option value="ALL">All Statuses</option>
              {VEHICLE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, ' ')}
                </option>
              ))}
            </select>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by Vehicle Type"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              <option value="ALL">All Vehicle Types</option>
              {VEHICLE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ')}
                </option>
              ))}
            </select>

            <select
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
              aria-label="Filter by Hub"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              <option value="ALL">All Hubs</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={loadVehicles}
              disabled={loading}
              className="min-h-[44px] px-3.5 rounded-xl text-xs gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              type="button"
              onClick={openCreateModal}
              className="min-h-[44px] px-4 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Add Fleet Vehicle
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={loadVehicles} className="min-h-[44px] rounded-xl text-xs">
            Retry
          </Button>
        </div>
      )}

      {/* Fleet Table */}
      <Card className="border border-gray-100 shadow-xs overflow-hidden">
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full min-w-[780px] text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                <th className="p-3.5">Registration No.</th>
                <th className="p-3.5">Vehicle Type &amp; Fuel</th>
                <th className="p-3.5">Capacity</th>
                <th className="p-3.5">Assigned Hub / Rider</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-gray-400">
                    Loading fleet vehicles...
                  </td>
                </tr>
              ) : vehicles.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-gray-400">
                    <Truck className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No fleet vehicles registered yet. Click &ldquo;Add Fleet Vehicle&rdquo; to onboard a delivery vehicle.
                  </td>
                </tr>
              ) : (
                vehicles.map((v) => {
                  const isActive = v.status !== 'INACTIVE';
                  return (
                    <tr key={v.id} className="hover:bg-gray-50/70 transition-colors">
                      <td className="p-3.5">
                        <div className="font-mono font-extrabold text-gray-900">{v.vehicleNumber}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">{v.vehicleType?.replace(/_/g, ' ')}</div>
                        <div className="text-[11px] text-gray-500">{v.fuelType}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-gray-900">{v.capacityWeightKg} kg</div>
                        <div className="text-[11px] text-gray-500">{v.capacityVolumeCbm} m³</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">
                          {v.assignedWarehouse?.name || 'Unassigned Hub'}
                        </div>
                        <div className="text-[11px] text-gray-500">
                          Rider: {v.assignedRider?.profile?.fullName || 'Unassigned'}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                            STATUS_BADGE[v.status] || 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {v.status?.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => openEditModal(v)}
                            className="min-h-[44px] px-3 rounded-xl text-xs gap-1"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={v.status === 'ON_TRIP' || busyId === `toggle:${v.id}`}
                            onClick={() => handleToggleActive(v)}
                            title={v.status === 'ON_TRIP' ? 'Complete or reassign trip before deactivating' : undefined}
                            className={`min-h-[44px] px-3 rounded-xl text-xs gap-1 ${
                              isActive ? 'text-amber-700 border-amber-200 hover:bg-amber-50' : 'text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                            }`}
                          >
                            <Power className="w-3.5 h-3.5" />
                            {isActive ? 'Deactivate' : 'Activate'}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busyId === `delete:${v.id}`}
                            onClick={() => handleDeleteVehicle(v)}
                            className="min-h-[44px] px-3 rounded-xl text-xs text-rose-700 border-rose-200 hover:bg-rose-50 gap-1"
                            aria-label={`Delete vehicle ${v.vehicleNumber}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* Create / Edit Fleet Vehicle Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-gray-900">
                  {editingVehicle ? `Edit Vehicle ${editingVehicle.vehicleNumber}` : 'Register Fleet Vehicle'}
                </h3>
                <p className="text-xs text-gray-500">Manage vehicle registration, payload capacity, hub &amp; rider assignment.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Registration Number *</label>
                  <Input
                    required
                    value={form.vehicleNumber}
                    onChange={(e) => setForm((p) => ({ ...p, vehicleNumber: e.target.value.toUpperCase() }))}
                    placeholder="e.g. DL-01-AB-1234"
                    className="min-h-[44px] mt-1 text-xs rounded-xl font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Vehicle Type</label>
                  <select
                    value={form.vehicleType}
                    onChange={(e) => setForm((p) => ({ ...p, vehicleType: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    {VEHICLE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Capacity (kg) *</label>
                  <Input
                    required
                    type="number"
                    step="any"
                    min="0.01"
                    value={form.capacityWeightKg}
                    onChange={(e) => setForm((p) => ({ ...p, capacityWeightKg: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Volume (m³)</label>
                  <Input
                    type="number"
                    step="any"
                    min="0.01"
                    value={form.capacityVolumeCbm}
                    onChange={(e) => setForm((p) => ({ ...p, capacityVolumeCbm: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Fuel Type</label>
                  <select
                    value={form.fuelType}
                    onChange={(e) => setForm((p) => ({ ...p, fuelType: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    {FUEL_TYPES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Assigned Hub</label>
                  <select
                    value={form.assignedWarehouseId}
                    onChange={(e) => setForm((p) => ({ ...p, assignedWarehouseId: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    <option value="">Unassigned</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.warehouseCode})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Assigned Rider</label>
                  <select
                    value={form.assignedRiderId}
                    onChange={(e) => setForm((p) => ({ ...p, assignedRiderId: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    <option value="">Unassigned</option>
                    {riders.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.profile?.fullName || r.id.slice(0, 8)} ({r.profile?.phone || 'Rider'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-gray-600">Status</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}
                  className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                >
                  {VEHICLE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowModal(false)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {submitting ? 'Saving...' : editingVehicle ? 'Update Vehicle' : 'Register Vehicle'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
