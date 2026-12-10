import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import {
  Boxes,
  Plus,
  Minus,
  SlidersHorizontal,
  RefreshCw,
  Search,
  AlertCircle,
  X,
  PackageSearch,
} from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import { getProducts } from '../../../services/ecommerceService';
import {
  buildWarehouseBinPayload,
  buildAdjustStockPayload,
} from '../../../utils/logisticsUiHelpers';
import { toast } from 'sonner';

const ADJUST_ACTIONS = [
  { value: 'RESTOCK', label: 'Restock (+ Available)' },
  { value: 'DEDUCT_AVAILABLE', label: 'Deduct (- Available)' },
  { value: 'RESERVE', label: 'Reserve (Available → Reserved)' },
  { value: 'RELEASE', label: 'Release (Reserved → Available)' },
  { value: 'MARK_DAMAGED', label: 'Mark Damaged (Available → Damaged)' },
  { value: 'WRITE_OFF_DAMAGED', label: 'Write Off Damaged (- Damaged)' },
];

export default function WarehouseStockTab({ warehouses = [], onRefresh }) {
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState({
    totalBins: 0,
    totalAvailable: 0,
    totalReserved: 0,
    totalDamaged: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [skuFilter, setSkuFilter] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // Allocate/Add Bin Stock modal
  const [showAllocateModal, setShowAllocateModal] = useState(false);
  const [allocSubmitting, setAllocSubmitting] = useState(false);
  const [productQuery, setProductQuery] = useState('');
  const [productSuggestions, setProductSuggestions] = useState([]);
  const [searchingProducts, setSearchingProducts] = useState(false);
  const [allocForm, setAllocForm] = useState({
    warehouseId: warehouses[0]?.id || '',
    productId: '',
    sku: '',
    zone: 'Zone-A',
    aisle: 'Aisle-01',
    rack: 'Rack-01',
    bin: 'Bin-01',
    availableStock: '10',
    reservedStock: '0',
    damagedStock: '0',
  });

  // Adjust Stock modal
  const [adjustingRow, setAdjustingRow] = useState(null);
  const [adjustMode, setAdjustMode] = useState('ACTION');
  const [adjustAction, setAdjustAction] = useState('RESTOCK');
  const [adjustQty, setAdjustQty] = useState('1');
  const [deltaAvailable, setDeltaAvailable] = useState('0');
  const [deltaDamaged, setDeltaDamaged] = useState('0');
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);
  const [quickBusyId, setQuickBusyId] = useState(null);

  const loadWarehouseStock = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const res = await logisticsApi.getWarehouseStock({
        warehouseId: warehouseFilter !== 'ALL' ? warehouseFilter : undefined,
        sku: skuFilter.trim() || undefined,
        search: searchTerm.trim() || undefined,
      });
      if (res?.success) {
        setRows(res.data || []);
        setSummary(
          res.summary || {
            totalBins: (res.data || []).length,
            totalAvailable: 0,
            totalReserved: 0,
            totalDamaged: 0,
          }
        );
      } else {
        setError(res?.message || 'Failed to load warehouse bin stock.');
      }
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Failed to load warehouse stock.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [warehouseFilter, skuFilter, searchTerm]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadWarehouseStock();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadWarehouseStock]);

  const handleProductLookup = async () => {
    if (!productQuery.trim()) return;
    try {
      setSearchingProducts(true);
      const list = await getProducts({ search: productQuery.trim(), limit: 10 });
      setProductSuggestions(Array.isArray(list) ? list : []);
    } catch {
      setProductSuggestions([]);
    } finally {
      setSearchingProducts(false);
    }
  };

  const openAllocateModal = () => {
    setAllocForm({
      warehouseId: warehouseFilter !== 'ALL' ? warehouseFilter : warehouses[0]?.id || '',
      productId: '',
      sku: '',
      zone: 'Zone-A',
      aisle: 'Aisle-01',
      rack: 'Rack-01',
      bin: 'Bin-01',
      availableStock: '10',
      reservedStock: '0',
      damagedStock: '0',
    });
    setProductQuery('');
    setProductSuggestions([]);
    setShowAllocateModal(true);
  };

  const handleAllocateSubmit = async (e) => {
    e.preventDefault();
    try {
      const payload = buildWarehouseBinPayload({
        ...allocForm,
        warehouseId: allocForm.warehouseId || warehouses[0]?.id || '',
      });
      setAllocSubmitting(true);
      const res = await logisticsApi.upsertWarehouseStockBin(payload);
      if (res?.success) {
        toast.success(res.message || 'Warehouse bin stock saved.');
        setShowAllocateModal(false);
        await loadWarehouseStock();
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to allocate bin stock');
    } finally {
      setAllocSubmitting(false);
    }
  };

  const handleQuickAdjust = async (row, action) => {
    try {
      setQuickBusyId(`${row.id}:${action}`);
      const payload = buildAdjustStockPayload({ mode: 'ACTION', action, quantity: 1 });
      const res = await logisticsApi.adjustWarehouseStock(row.id, payload);
      if (res?.success) {
        toast.success(
          `${action === 'RESTOCK' ? '+1 added to' : '-1 deducted from'} ${row.bin} (${row.product?.sku || row.productId.slice(0, 6)})`
        );
        await loadWarehouseStock();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Stock adjustment failed');
    } finally {
      setQuickBusyId(null);
    }
  };

  const openAdjustModal = (row) => {
    setAdjustingRow(row);
    setAdjustMode('ACTION');
    setAdjustAction('RESTOCK');
    setAdjustQty('1');
    setDeltaAvailable('0');
    setDeltaDamaged('0');
  };

  const handleAdjustSubmit = async (e) => {
    e.preventDefault();
    if (!adjustingRow) return;
    try {
      const payload = buildAdjustStockPayload({
        mode: adjustMode,
        action: adjustAction,
        quantity: adjustQty,
        deltaAvailable,
        deltaDamaged,
      });
      setAdjustSubmitting(true);
      const res = await logisticsApi.adjustWarehouseStock(adjustingRow.id, payload);
      if (res?.success) {
        toast.success(res.message || 'Warehouse bin stock updated.');
        setAdjustingRow(null);
        await loadWarehouseStock();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to adjust bin stock');
    } finally {
      setAdjustSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Pills */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-2xl bg-white border border-gray-100 shadow-xs">
          <div className="text-[11px] font-bold text-gray-500 uppercase">Allocated Bins</div>
          <div className="text-xl font-black text-gray-900 mt-0.5">{summary.totalBins || 0}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-100">
          <div className="text-[11px] font-bold text-emerald-700 uppercase">Available Stock</div>
          <div className="text-xl font-black text-emerald-900 mt-0.5">{summary.totalAvailable || 0}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-100">
          <div className="text-[11px] font-bold text-amber-700 uppercase">Reserved Stock</div>
          <div className="text-xl font-black text-amber-900 mt-0.5">{summary.totalReserved || 0}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-rose-50/70 border border-rose-100">
          <div className="text-[11px] font-bold text-rose-700 uppercase">Damaged Stock</div>
          <div className="text-xl font-black text-rose-900 mt-0.5">{summary.totalDamaged || 0}</div>
        </div>
      </div>

      {/* Filters & Primary Actions */}
      <Card className="border border-gray-100 shadow-xs">
        <CardContent className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search bin, aisle, rack, product..."
                className="pl-9 min-h-[44px] text-xs rounded-xl bg-gray-50/50"
              />
            </div>
            <Input
              value={skuFilter}
              onChange={(e) => setSkuFilter(e.target.value)}
              placeholder="Filter by SKU or Product ID..."
              className="min-h-[44px] text-xs rounded-xl bg-gray-50/50"
            />
            <select
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
              aria-label="Filter by Warehouse"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              <option value="ALL">All Warehouses ({warehouses.length})</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.warehouseCode})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={loadWarehouseStock}
              disabled={loading}
              className="min-h-[44px] px-3.5 rounded-xl text-xs gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              type="button"
              onClick={openAllocateModal}
              className="min-h-[44px] px-4 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Allocate Bin Stock
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={loadWarehouseStock} className="min-h-[44px] rounded-xl text-xs">
            Retry
          </Button>
        </div>
      )}

      {/* Bin Inventory Table */}
      <Card className="border border-gray-100 shadow-xs overflow-hidden">
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full min-w-[780px] text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                <th className="p-3.5">SKU &amp; Product</th>
                <th className="p-3.5">Warehouse Hub</th>
                <th className="p-3.5">Bin Location (Zone / Aisle / Rack / Bin)</th>
                <th className="p-3.5 text-center">Available</th>
                <th className="p-3.5 text-center">Reserved</th>
                <th className="p-3.5 text-center">Damaged</th>
                <th className="p-3.5 text-right">Adjust Stock</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    Loading warehouse bin inventory...
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    <Boxes className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No warehouse bins match your filters. Click &ldquo;Allocate Bin Stock&rdquo; to assign SKU inventory.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50/70 transition-colors">
                    <td className="p-3.5">
                      <div className="font-bold text-gray-900 line-clamp-1">
                        {r.product?.title || 'Catalog Product'}
                      </div>
                      <div className="font-mono text-[11px] text-[#b7004d] font-semibold mt-0.5">
                        SKU: {r.product?.sku || r.productId.slice(0, 8)}
                      </div>
                    </td>
                    <td className="p-3.5">
                      <div className="font-semibold text-gray-800">{r.warehouse?.name || 'Hub'}</div>
                      <div className="text-[11px] text-gray-500">
                        {r.warehouse?.warehouseCode} • {r.warehouse?.city || ''}
                      </div>
                    </td>
                    <td className="p-3.5">
                      <div className="flex flex-wrap gap-1 font-mono text-[11px]">
                        <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-700">{r.zone}</span>
                        <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-700">{r.aisle}</span>
                        <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-700">{r.rack}</span>
                        <span className="px-2 py-0.5 rounded-md bg-pink-50 text-[#b7004d] font-bold">{r.bin}</span>
                      </div>
                    </td>
                    <td className="p-3.5 text-center">
                      <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-extrabold">
                        {r.availableStock}
                      </span>
                    </td>
                    <td className="p-3.5 text-center">
                      <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 font-extrabold">
                        {r.reservedStock}
                      </span>
                    </td>
                    <td className="p-3.5 text-center">
                      <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 font-extrabold">
                        {r.damagedStock}
                      </span>
                    </td>
                    <td className="p-3.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={quickBusyId === `${r.id}:DEDUCT_AVAILABLE`}
                          onClick={() => handleQuickAdjust(r, 'DEDUCT_AVAILABLE')}
                          className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl text-xs"
                          title="Deduct 1 Available"
                          aria-label={`Decrease available stock in ${r.bin}`}
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={quickBusyId === `${r.id}:RESTOCK`}
                          onClick={() => handleQuickAdjust(r, 'RESTOCK')}
                          className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl text-xs"
                          title="Add 1 Available"
                          aria-label={`Increase available stock in ${r.bin}`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          type="button"
                          onClick={() => openAdjustModal(r)}
                          className="min-h-[44px] px-3 rounded-xl text-xs bg-gray-900 hover:bg-gray-800 text-white gap-1"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Adjust
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* Allocate / Upsert Bin Stock Modal */}
      {showAllocateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-gray-900">Allocate / Add Bin Stock</h3>
                <p className="text-xs text-gray-500">Assign a SKU or product to a physical warehouse bin location.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowAllocateModal(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAllocateSubmit} className="space-y-3.5">
              <div>
                <label className="text-[11px] font-bold text-gray-600">Target Warehouse *</label>
                <select
                  required
                  value={allocForm.warehouseId}
                  onChange={(e) => setAllocForm((p) => ({ ...p, warehouseId: e.target.value }))}
                  className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                >
                  <option value="">Select warehouse...</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.warehouseCode})
                    </option>
                  ))}
                </select>
              </div>

              {/* Optional Product Lookup Helper */}
              <div className="p-3 rounded-2xl bg-gray-50 border border-gray-100 space-y-2">
                <label className="text-[11px] font-bold text-gray-600 flex items-center gap-1">
                  <PackageSearch className="w-3.5 h-3.5 text-[#b7004d]" /> Quick Catalog Lookup (Optional)
                </label>
                <div className="flex gap-2">
                  <Input
                    value={productQuery}
                    onChange={(e) => setProductQuery(e.target.value)}
                    placeholder="Search product title..."
                    className="min-h-[44px] text-xs bg-white rounded-xl"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleProductLookup}
                    disabled={searchingProducts}
                    className="min-h-[44px] px-3 text-xs rounded-xl shrink-0"
                  >
                    {searchingProducts ? 'Searching...' : 'Find'}
                  </Button>
                </div>
                {productSuggestions.length > 0 && (
                  <div className="max-h-32 overflow-y-auto divide-y divide-gray-100 bg-white rounded-xl border border-gray-200">
                    {productSuggestions.map((prod) => (
                      <button
                        key={prod.id}
                        type="button"
                        onClick={() => {
                          setAllocForm((p) => ({
                            ...p,
                            productId: prod.id,
                            sku: prod.sku || prod.id,
                          }));
                          setProductSuggestions([]);
                        }}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-pink-50 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-semibold text-gray-800 truncate">{prod.title}</span>
                        <span className="font-mono text-[10px] text-[#b7004d] shrink-0">{prod.sku || prod.id.slice(0, 8)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">SKU *</label>
                  <Input
                    value={allocForm.sku}
                    onChange={(e) => setAllocForm((p) => ({ ...p, sku: e.target.value }))}
                    placeholder="e.g. KURTI-BLK-M"
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Product ID (if no SKU)</label>
                  <Input
                    value={allocForm.productId}
                    onChange={(e) => setAllocForm((p) => ({ ...p, productId: e.target.value }))}
                    placeholder="UUID"
                    className="min-h-[44px] mt-1 text-xs rounded-xl font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Zone</label>
                  <Input
                    value={allocForm.zone}
                    onChange={(e) => setAllocForm((p) => ({ ...p, zone: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Aisle</label>
                  <Input
                    value={allocForm.aisle}
                    onChange={(e) => setAllocForm((p) => ({ ...p, aisle: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Rack</label>
                  <Input
                    value={allocForm.rack}
                    onChange={(e) => setAllocForm((p) => ({ ...p, rack: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Bin *</label>
                  <Input
                    required
                    value={allocForm.bin}
                    onChange={(e) => setAllocForm((p) => ({ ...p, bin: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Available</label>
                  <Input
                    type="number"
                    min="0"
                    value={allocForm.availableStock}
                    onChange={(e) => setAllocForm((p) => ({ ...p, availableStock: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Reserved</label>
                  <Input
                    type="number"
                    min="0"
                    value={allocForm.reservedStock}
                    onChange={(e) => setAllocForm((p) => ({ ...p, reservedStock: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Damaged</label>
                  <Input
                    type="number"
                    min="0"
                    value={allocForm.damagedStock}
                    onChange={(e) => setAllocForm((p) => ({ ...p, damagedStock: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowAllocateModal(false)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={allocSubmitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {allocSubmitting ? 'Saving...' : 'Save Bin Stock'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adjust Bin Stock Modal */}
      {adjustingRow && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-gray-900">Adjust Bin Stock</h3>
                <p className="text-xs text-gray-500">
                  {adjustingRow.product?.title || adjustingRow.productId} • {adjustingRow.bin}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustingRow(null)}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center text-xs bg-gray-50 p-3 rounded-2xl">
              <div>
                <div className="text-gray-500">Available</div>
                <div className="font-black text-emerald-700 text-sm">{adjustingRow.availableStock}</div>
              </div>
              <div>
                <div className="text-gray-500">Reserved</div>
                <div className="font-black text-amber-700 text-sm">{adjustingRow.reservedStock}</div>
              </div>
              <div>
                <div className="text-gray-500">Damaged</div>
                <div className="font-black text-rose-700 text-sm">{adjustingRow.damagedStock}</div>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setAdjustMode('ACTION')}
                className={`flex-1 min-h-[44px] rounded-xl text-xs font-bold cursor-pointer ${
                  adjustMode === 'ACTION' ? 'bg-[#b7004d] text-white' : 'bg-gray-100 text-gray-700'
                }`}
              >
                Guided Action
              </button>
              <button
                type="button"
                onClick={() => setAdjustMode('DELTA')}
                className={`flex-1 min-h-[44px] rounded-xl text-xs font-bold cursor-pointer ${
                  adjustMode === 'DELTA' ? 'bg-[#b7004d] text-white' : 'bg-gray-100 text-gray-700'
                }`}
              >
                Signed Delta (+/-)
              </button>
            </div>

            <form onSubmit={handleAdjustSubmit} className="space-y-3.5">
              {adjustMode === 'ACTION' ? (
                <>
                  <div>
                    <label className="text-[11px] font-bold text-gray-600">Adjustment Operation</label>
                    <select
                      value={adjustAction}
                      onChange={(e) => setAdjustAction(e.target.value)}
                      className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                    >
                      {ADJUST_ACTIONS.map((a) => (
                        <option key={a.value} value={a.value}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-gray-600">Quantity *</label>
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      value={adjustQty}
                      onChange={(e) => setAdjustQty(e.target.value)}
                      className="min-h-[44px] mt-1 text-xs rounded-xl"
                    />
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-gray-600">Delta Available (+/-)</label>
                    <Input
                      type="number"
                      step="1"
                      value={deltaAvailable}
                      onChange={(e) => setDeltaAvailable(e.target.value)}
                      className="min-h-[44px] mt-1 text-xs rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-gray-600">Delta Damaged (+/-)</label>
                    <Input
                      type="number"
                      step="1"
                      value={deltaDamaged}
                      onChange={(e) => setDeltaDamaged(e.target.value)}
                      className="min-h-[44px] mt-1 text-xs rounded-xl"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAdjustingRow(null)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={adjustSubmitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {adjustSubmitting ? 'Applying...' : 'Apply Adjustment'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
