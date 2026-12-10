import { useState, useEffect, useCallback } from 'react';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import {
  Boxes,
  Plus,
  Trash2,
  X,
  Barcode,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import {
  computeSplitWeights,
  validateSplitPackages,
} from '../../../utils/logisticsUiHelpers';
import { toast } from 'sonner';

const BOX_TYPES = ['SMALL_BOX', 'MEDIUM_BOX', 'LARGE_CARTON', 'POLY_MAILER'];
const TERMINAL_STATUSES = new Set(['DELIVERED', 'CANCELLED', 'RETURNED_TO_WAREHOUSE']);

function makeEmptyBox(idx = 1) {
  return {
    boxType: 'MEDIUM_BOX',
    weightKg: '0.5',
    lengthCm: '20',
    widthCm: '15',
    heightCm: '10',
    contents: `Carton ${idx} items`,
  };
}

export default function SplitPackagesModal({ shipment, onClose, onUpdated }) {
  const [existingPackages, setExistingPackages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rows, setRows] = useState([makeEmptyBox(1), makeEmptyBox(2)]);
  const [submitting, setSubmitting] = useState(false);

  const shipmentId = shipment?.id;
  const isTerminal = TERMINAL_STATUSES.has(shipment?.status);

  const loadPackages = useCallback(async () => {
    if (!shipmentId) return;
    try {
      setLoading(true);
      setError('');
      const res = await logisticsApi.getShipmentPackages(shipmentId);
      if (res?.success) {
        const list = res.data || [];
        setExistingPackages(list);
        if (list.length > 0) {
          setRows(
            list.map((pkg, idx) => ({
              boxType: pkg.boxType || 'MEDIUM_BOX',
              weightKg: String(pkg.weightKg ?? 0.5),
              lengthCm: String(pkg.lengthCm ?? 20),
              widthCm: String(pkg.widthCm ?? 15),
              heightCm: String(pkg.heightCm ?? 10),
              contents:
                pkg.contents ||
                (Array.isArray(pkg.items) && pkg.items.length > 0
                  ? pkg.items.map((it) => it.product?.title || it.productId).join(', ')
                  : `Box ${idx + 1}`),
            }))
          );
        }
      } else {
        setError(res?.message || 'Failed to load shipment packages.');
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to load shipment packages.');
    } finally {
      setLoading(false);
    }
  }, [shipmentId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPackages();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadPackages]);

  const updateRow = (idx, key, val) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [key]: val } : r)));
  };

  const addRow = () => {
    setRows((prev) => [...prev, makeEmptyBox(prev.length + 1)]);
  };

  const removeRow = (idx) => {
    if (rows.length <= 1) return;
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const validated = validateSplitPackages(rows);
      setSubmitting(true);
      const res = await logisticsApi.splitShipmentPackages(shipment.id, validated);
      if (res?.success) {
        toast.success(res.message || `Shipment split into ${validated.length} package(s).`);
        await loadPackages();
        onUpdated?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to split shipment packages');
    } finally {
      setSubmitting(false);
    }
  };

  const liveWeights = computeSplitWeights(rows);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-3xl max-w-3xl w-full max-h-[92vh] overflow-y-auto shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-gray-100 pb-3 gap-3">
          <div>
            <h3 className="text-base font-extrabold text-gray-900 flex items-center gap-2">
              <Boxes className="w-5 h-5 text-[#b7004d]" />
              Multi-Package Split — {shipment?.shipmentNumber}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              AWB: <span className="font-mono font-bold text-gray-700">{shipment?.awbNumber || 'Pending'}</span> •{' '}
              Current Packages: <strong>{existingPackages.length || shipment?.totalPackages || 1}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer shrink-0"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Existing Shipment Packages & Barcodes */}
        <div className="space-y-2">
          <h4 className="text-xs font-extrabold text-gray-700 uppercase tracking-wider">
            Existing Cartons &amp; Barcodes ({existingPackages.length})
          </h4>
          {loading ? (
            <div className="p-4 rounded-2xl bg-gray-50 text-xs text-gray-500 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#b7004d]" />
              Loading existing ShipmentPackage barcodes...
            </div>
          ) : error ? (
            <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : existingPackages.length === 0 ? (
            <div className="p-3.5 rounded-2xl bg-gray-50 border border-gray-100 text-xs text-gray-500">
              No individual ShipmentPackage barcodes generated yet. Define packages below to split and generate barcodes.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {existingPackages.map((pkg) => (
                <div
                  key={pkg.id}
                  className="p-3 rounded-2xl bg-gray-50 border border-gray-200 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-gray-900">{pkg.packageNumber}</span>
                    <span className="px-2 py-0.5 rounded-full bg-pink-50 text-[#b7004d] text-[10px] font-bold">
                      {pkg.boxType?.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-gray-700 flex items-center gap-1.5 break-all">
                    <Barcode className="w-3.5 h-3.5 text-gray-500 shrink-0" />
                    <span>{pkg.barcode || 'Pending Barcode'}</span>
                  </div>
                  <div className="text-[11px] text-gray-500">
                    {pkg.weightKg} kg • {pkg.lengthCm}×{pkg.widthCm}×{pkg.heightCm} cm
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Multi-Package Split Editor */}
        {isTerminal ? (
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-800 font-semibold">
            Shipment is in <strong>{shipment.status}</strong> state and can no longer be re-split into new packages.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold text-gray-700 uppercase tracking-wider">
                Configure Split Cartons ({rows.length})
              </h4>
              <Button
                type="button"
                variant="outline"
                onClick={addRow}
                className="min-h-[44px] px-3.5 rounded-xl text-xs gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Package Box
              </Button>
            </div>

            <div className="space-y-3">
              {rows.map((row, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-2xl border border-gray-200 bg-gray-50/60 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-gray-900">Package #{idx + 1}</span>
                    {rows.length > 1 && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => removeRow(idx)}
                        className="min-h-[44px] px-3 rounded-xl text-xs text-rose-700 border-rose-200 hover:bg-rose-50 gap-1"
                        aria-label={`Remove package ${idx + 1}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </Button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    <div className="col-span-2 sm:col-span-1">
                      <label className="text-[11px] font-bold text-gray-600">Box Type</label>
                      <select
                        value={row.boxType}
                        onChange={(e) => updateRow(idx, 'boxType', e.target.value)}
                        className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
                      >
                        {BOX_TYPES.map((bt) => (
                          <option key={bt} value={bt}>
                            {bt.replace(/_/g, ' ')}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-gray-600">Weight (kg) *</label>
                      <Input
                        required
                        type="number"
                        step="0.05"
                        min="0.05"
                        value={row.weightKg}
                        onChange={(e) => updateRow(idx, 'weightKg', e.target.value)}
                        className="min-h-[44px] mt-1 text-xs bg-white rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-gray-600">L (cm) *</label>
                      <Input
                        required
                        type="number"
                        step="0.5"
                        min="1"
                        value={row.lengthCm}
                        onChange={(e) => updateRow(idx, 'lengthCm', e.target.value)}
                        className="min-h-[44px] mt-1 text-xs bg-white rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-gray-600">W (cm) *</label>
                      <Input
                        required
                        type="number"
                        step="0.5"
                        min="1"
                        value={row.widthCm}
                        onChange={(e) => updateRow(idx, 'widthCm', e.target.value)}
                        className="min-h-[44px] mt-1 text-xs bg-white rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-gray-600">H (cm) *</label>
                      <Input
                        required
                        type="number"
                        step="0.5"
                        min="1"
                        value={row.heightCm}
                        onChange={(e) => updateRow(idx, 'heightCm', e.target.value)}
                        className="min-h-[44px] mt-1 text-xs bg-white rounded-xl"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-gray-600">Box Contents / Items Description</label>
                    <Input
                      value={row.contents}
                      onChange={(e) => updateRow(idx, 'contents', e.target.value)}
                      placeholder="e.g. 2x Cotton Kurtis, 1x Dupatta"
                      className="min-h-[44px] mt-1 text-xs bg-white rounded-xl"
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Live Weight Calculation Bar */}
            <div className="p-3.5 rounded-2xl bg-pink-50/70 border border-pink-100 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap gap-4">
                <span>
                  Dead Wt: <strong>{liveWeights.totalDeadWeightKg} kg</strong>
                </span>
                <span>
                  Volumetric Wt: <strong>{liveWeights.totalVolumetricWeightKg} kg</strong>
                </span>
                <span className="text-[#b7004d]">
                  Billable Wt: <strong>{liveWeights.billableWeightKg} kg</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Close
                </Button>
                <Button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {submitting ? 'Splitting Packages...' : `Save Split (${rows.length} Boxes)`}
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
