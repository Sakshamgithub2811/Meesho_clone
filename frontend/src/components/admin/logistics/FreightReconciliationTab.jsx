import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import {
  Receipt,
  Plus,
  Download,
  RefreshCw,
  Search,
  CheckCircle2,
  RotateCcw,
  AlertCircle,
  Pencil,
  X,
} from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import {
  getExpenseVarianceInfo,
  buildFreightExpensePayload,
} from '../../../utils/logisticsUiHelpers';
import { toast } from 'sonner';

const EXPENSE_TYPES = ['FORWARD_FREIGHT', 'REVERSE_FREIGHT', 'COD_FEE', 'RTO_SURCHARGE'];
const RECON_STATUSES = ['ALL', 'PENDING', 'DISCREPANCY', 'MATCHED', 'SETTLED'];

const RECON_BADGE = {
  PENDING: 'bg-amber-100 text-amber-800',
  SETTLED: 'bg-emerald-100 text-emerald-700',
  MATCHED: 'bg-blue-100 text-blue-700',
  DISCREPANCY: 'bg-rose-100 text-rose-700',
};

const VARIANCE_BADGE = {
  DISCREPANCY_HIGH: 'bg-rose-50 text-rose-700 border border-rose-200',
  SAVING: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  MATCHED: 'bg-gray-100 text-gray-700',
  PENDING: 'bg-amber-50 text-amber-700',
};

export default function FreightReconciliationTab({
  shipments = [],
  manifests = [],
  partners = [],
  onRefresh,
}) {
  const [expenses, setExpenses] = useState([]);
  const [summary, setSummary] = useState({
    totalEstimated: 0,
    totalActual: 0,
    totalVariance: 0,
    discrepancyCount: 0,
    settledCount: 0,
    matchedCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportingCsv, setExportingCsv] = useState(false);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [partnerFilter, setPartnerFilter] = useState('ALL');

  // Log Expense Modal
  const [showLogModal, setShowLogModal] = useState(false);
  const [logSubmitting, setLogSubmitting] = useState(false);
  const [logForm, setLogForm] = useState({
    shipmentId: '',
    partnerId: '',
    manifestId: '',
    expenseType: 'FORWARD_FREIGHT',
    estimatedAmount: '',
    actualBilledAmount: '',
    invoiceNumber: '',
    notes: '',
  });

  // Update Actual Billed modal
  const [editingExpense, setEditingExpense] = useState(null);
  const [editActual, setEditActual] = useState('');
  const [editInvoice, setEditInvoice] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [busyToggleId, setBusyToggleId] = useState(null);

  const loadExpenses = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const res = await logisticsApi.getFreightExpenses({
        reconciliationStatus: statusFilter !== 'ALL' ? statusFilter : undefined,
        partnerId: partnerFilter !== 'ALL' ? partnerFilter : undefined,
        search: searchTerm.trim() || undefined,
      });
      if (res?.success) {
        setExpenses(res.data || []);
        setSummary(
          res.summary || {
            totalEstimated: 0,
            totalActual: 0,
            totalVariance: 0,
            discrepancyCount: 0,
            settledCount: 0,
            matchedCount: 0,
          }
        );
      } else {
        setError(res?.message || 'Failed to load freight expenses.');
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to load freight expenses.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, partnerFilter, searchTerm]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadExpenses();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadExpenses]);

  const handleDownloadCsv = async () => {
    try {
      setExportingCsv(true);
      await logisticsApi.exportFreightExpensesCsv({
        reconciliationStatus: statusFilter !== 'ALL' ? statusFilter : undefined,
        partnerId: partnerFilter !== 'ALL' ? partnerFilter : undefined,
        search: searchTerm.trim() || undefined,
      });
      toast.success('Freight reconciliation CSV exported.');
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to export CSV');
    } finally {
      setExportingCsv(false);
    }
  };

  const openLogModal = () => {
    const defaultShip = shipments[0] || null;
    setLogForm({
      shipmentId: defaultShip?.id || '',
      partnerId: defaultShip?.partnerId || partners[0]?.id || '',
      manifestId: defaultShip?.manifestId || '',
      expenseType: 'FORWARD_FREIGHT',
      estimatedAmount: defaultShip ? String(defaultShip.estimatedShippingCost ?? 0) : '',
      actualBilledAmount: '',
      invoiceNumber: '',
      notes: '',
    });
    setShowLogModal(true);
  };

  const handleShipmentSelect = (shipmentId) => {
    const matched = shipments.find((s) => s.id === shipmentId);
    setLogForm((prev) => ({
      ...prev,
      shipmentId,
      partnerId: matched?.partnerId || prev.partnerId,
      manifestId: matched?.manifestId || prev.manifestId,
      estimatedAmount:
        matched?.estimatedShippingCost !== undefined
          ? String(matched.estimatedShippingCost)
          : prev.estimatedAmount,
    }));
  };

  const handleLogSubmit = async (e) => {
    e.preventDefault();
    try {
      const payload = buildFreightExpensePayload(logForm);
      setLogSubmitting(true);
      const res = await logisticsApi.createFreightExpense(payload);
      if (res?.success) {
        toast.success(res.message || 'Freight expense logged.');
        setShowLogModal(false);
        await loadExpenses();
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to log freight expense');
    } finally {
      setLogSubmitting(false);
    }
  };

  const handleToggleReconcile = async (item) => {
    const nextReconciled = !item.reconciled;
    try {
      setBusyToggleId(item.id);
      const res = await logisticsApi.reconcileFreightExpense(item.id, {
        reconciled: nextReconciled,
      });
      if (res?.success) {
        toast.success(res.message || 'Reconciliation status updated.');
        await loadExpenses();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to toggle reconciliation');
    } finally {
      setBusyToggleId(null);
    }
  };

  const openEditModal = (item) => {
    setEditingExpense(item);
    setEditActual(item.actualCost !== null && item.actualCost !== undefined ? String(item.actualCost) : '');
    setEditInvoice(item.invoiceNumber || '');
    setEditNotes(item.notes || '');
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editingExpense) return;
    try {
      setEditSubmitting(true);
      const res = await logisticsApi.reconcileFreightExpense(editingExpense.id, {
        actualBilledAmount: editActual === '' ? null : Number(editActual),
        invoiceNumber: editInvoice.trim() || null,
        notes: editNotes.trim() || null,
      });
      if (res?.success) {
        toast.success(res.message || 'Freight invoice updated.');
        setEditingExpense(null);
        await loadExpenses();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to update expense');
    } finally {
      setEditSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-3.5 rounded-2xl bg-white border border-gray-100 shadow-xs">
          <div className="text-[11px] font-bold text-gray-500 uppercase">Estimated Freight</div>
          <div className="text-lg font-black text-gray-900 mt-0.5">
            ₹{Number(summary.totalEstimated || 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white border border-gray-100 shadow-xs">
          <div className="text-[11px] font-bold text-gray-500 uppercase">Actual Billed</div>
          <div className="text-lg font-black text-gray-900 mt-0.5">
            ₹{Number(summary.totalActual || 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-rose-50/70 border border-rose-100">
          <div className="text-[11px] font-bold text-rose-700 uppercase">Net Variance</div>
          <div className="text-lg font-black text-rose-900 mt-0.5">
            {summary.totalVariance > 0 ? `+₹${summary.totalVariance}` : `₹${summary.totalVariance || 0}`}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-100">
          <div className="text-[11px] font-bold text-amber-700 uppercase">Discrepancies</div>
          <div className="text-lg font-black text-amber-900 mt-0.5">{summary.discrepancyCount || 0}</div>
        </div>
        <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-100 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-bold text-emerald-700 uppercase">Settled Bills</div>
          <div className="text-lg font-black text-emerald-900 mt-0.5">{summary.settledCount || 0}</div>
        </div>
      </div>

      {/* Filters & Actions */}
      <Card className="border border-gray-100 shadow-xs">
        <CardContent className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search invoice, shipment, AWB..."
                className="pl-9 min-h-[44px] text-xs rounded-xl bg-gray-50/50"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by Reconciliation Status"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              {RECON_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === 'ALL' ? 'All Recon Statuses' : s}
                </option>
              ))}
            </select>

            <select
              value={partnerFilter}
              onChange={(e) => setPartnerFilter(e.target.value)}
              aria-label="Filter by Courier Partner"
              className="min-h-[44px] text-xs font-semibold border border-gray-200 rounded-xl px-3 bg-white text-gray-800"
            >
              <option value="ALL">All Courier Partners</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={loadExpenses}
              disabled={loading}
              className="min-h-[44px] px-3.5 rounded-xl text-xs gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleDownloadCsv}
              disabled={exportingCsv}
              className="min-h-[44px] px-3.5 rounded-xl text-xs border-emerald-300 text-emerald-700 bg-emerald-50/70 hover:bg-emerald-100 gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {exportingCsv ? 'Exporting...' : 'Download CSV'}
            </Button>
            <Button
              type="button"
              onClick={openLogModal}
              className="min-h-[44px] px-4 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Log Expense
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
          <Button type="button" size="sm" variant="outline" onClick={loadExpenses} className="min-h-[44px] rounded-xl text-xs">
            Retry
          </Button>
        </div>
      )}

      {/* Expenses Reconciliation Table */}
      <Card className="border border-gray-100 shadow-xs overflow-hidden">
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full min-w-[840px] text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                <th className="p-3.5">Shipment / Manifest</th>
                <th className="p-3.5">Carrier &amp; Invoice</th>
                <th className="p-3.5 text-right">Estimated</th>
                <th className="p-3.5 text-right">Actual Billed</th>
                <th className="p-3.5 text-center">Variance</th>
                <th className="p-3.5 text-center">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    Loading freight reconciliation ledger...
                  </td>
                </tr>
              ) : expenses.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    <Receipt className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No freight expense records match your filters. Click &ldquo;Log Expense&rdquo; to reconcile carrier invoices.
                  </td>
                </tr>
              ) : (
                expenses.map((item) => {
                  const varInfo = getExpenseVarianceInfo({
                    estimatedCost: item.estimatedCost,
                    actualCost: item.actualCost,
                  });
                  return (
                    <tr key={item.id} className="hover:bg-gray-50/70 transition-colors">
                      <td className="p-3.5">
                        <div className="font-bold text-gray-900">
                          {item.shipment?.shipmentNumber || item.shipmentId.slice(0, 8)}
                        </div>
                        <div className="font-mono text-[11px] text-[#b7004d]">
                          AWB: {item.shipment?.awbNumber || 'Pending'}
                        </div>
                        {item.manifest?.manifestNumber && (
                          <div className="text-[11px] text-gray-500">
                            Manifest: {item.manifest.manifestNumber}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">{item.partner?.name || 'Carrier'}</div>
                        <div className="text-[11px] text-gray-500">
                          {item.expenseType?.replace(/_/g, ' ')}
                          {item.invoiceNumber ? ` • ${item.invoiceNumber}` : ''}
                        </div>
                        {item.notes && (
                          <div className="text-[11px] text-gray-400 line-clamp-1">{item.notes}</div>
                        )}
                      </td>
                      <td className="p-3.5 text-right font-semibold text-gray-800">
                        ₹{Number(item.estimatedCost || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="p-3.5 text-right font-bold text-gray-900">
                        {item.actualCost !== null && item.actualCost !== undefined
                          ? `₹${Number(item.actualCost).toLocaleString('en-IN')}`
                          : '—'}
                      </td>
                      <td className="p-3.5 text-center">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                            VARIANCE_BADGE[varInfo.tone] || 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {varInfo.label}
                        </span>
                      </td>
                      <td className="p-3.5 text-center">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                            RECON_BADGE[item.reconciliationStatus] || 'bg-gray-100 text-gray-700'
                          }`}
                        >
                          {item.reconciliationStatus}
                        </span>
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => openEditModal(item)}
                            className="min-h-[44px] px-3 rounded-xl text-xs gap-1"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Bill
                          </Button>
                          <Button
                            type="button"
                            disabled={busyToggleId === item.id}
                            onClick={() => handleToggleReconcile(item)}
                            className={`min-h-[44px] px-3 rounded-xl text-xs gap-1 ${
                              item.reconciled
                                ? 'bg-gray-200 hover:bg-gray-300 text-gray-800'
                                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            }`}
                          >
                            {item.reconciled ? (
                              <>
                                <RotateCcw className="w-3.5 h-3.5" />
                                Unsettle
                              </>
                            ) : (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Reconcile
                              </>
                            )}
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

      {/* Log Freight Expense Modal */}
      {showLogModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-gray-900">Log Freight Expense</h3>
                <p className="text-xs text-gray-500">Record carrier invoice vs estimated freight for variance audit.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowLogModal(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleLogSubmit} className="space-y-3.5">
              <div>
                <label className="text-[11px] font-bold text-gray-600">Shipment *</label>
                {shipments.length > 0 ? (
                  <select
                    value={logForm.shipmentId}
                    onChange={(e) => handleShipmentSelect(e.target.value)}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    <option value="">Select shipment...</option>
                    {shipments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.shipmentNumber} ({s.awbNumber || 'No AWB'}) • Est ₹{s.estimatedShippingCost ?? 0}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    required
                    value={logForm.shipmentId}
                    onChange={(e) => setLogForm((p) => ({ ...p, shipmentId: e.target.value }))}
                    placeholder="Shipment UUID"
                    className="min-h-[44px] mt-1 text-xs rounded-xl font-mono"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Courier Partner</label>
                  <select
                    value={logForm.partnerId}
                    onChange={(e) => setLogForm((p) => ({ ...p, partnerId: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    <option value="">Use Shipment Partner</option>
                    {partners.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Dispatch Manifest (Optional)</label>
                  <select
                    value={logForm.manifestId}
                    onChange={(e) => setLogForm((p) => ({ ...p, manifestId: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    <option value="">None</option>
                    {manifests.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.manifestNumber}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Expense Type</label>
                  <select
                    value={logForm.expenseType}
                    onChange={(e) => setLogForm((p) => ({ ...p, expenseType: e.target.value }))}
                    className="w-full min-h-[44px] mt-1 text-xs border border-gray-300 rounded-xl px-3 bg-white"
                  >
                    {EXPENSE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Estimated (₹)</label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={logForm.estimatedAmount}
                    onChange={(e) => setLogForm((p) => ({ ...p, estimatedAmount: e.target.value }))}
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Actual Billed (₹)</label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={logForm.actualBilledAmount}
                    onChange={(e) => setLogForm((p) => ({ ...p, actualBilledAmount: e.target.value }))}
                    placeholder="e.g. 92"
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Carrier Invoice #</label>
                  <Input
                    value={logForm.invoiceNumber}
                    onChange={(e) => setLogForm((p) => ({ ...p, invoiceNumber: e.target.value }))}
                    placeholder="e.g. DEL-INV-2026-01"
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Notes</label>
                  <Input
                    value={logForm.notes}
                    onChange={(e) => setLogForm((p) => ({ ...p, notes: e.target.value }))}
                    placeholder="Weight surcharge / COD fee..."
                    className="min-h-[44px] mt-1 text-xs rounded-xl"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowLogModal(false)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={logSubmitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {logSubmitting ? 'Saving...' : 'Save Freight Expense'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Update Actual Billed Amount Modal */}
      {editingExpense && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-gray-100 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-gray-900">Update Carrier Invoice</h3>
                <p className="text-xs text-gray-500">
                  {editingExpense.shipment?.shipmentNumber} • Estimated: ₹{editingExpense.estimatedCost}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingExpense(null)}
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-gray-500 hover:bg-gray-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-3.5">
              <div>
                <label className="text-[11px] font-bold text-gray-600">Actual Billed Amount (₹)</label>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Leave blank to clear invoice"
                  value={editActual}
                  onChange={(e) => setEditActual(e.target.value)}
                  className="min-h-[44px] mt-1 text-xs rounded-xl"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Invoice Number</label>
                <Input
                  value={editInvoice}
                  onChange={(e) => setEditInvoice(e.target.value)}
                  className="min-h-[44px] mt-1 text-xs rounded-xl"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Audit Notes</label>
                <Input
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="min-h-[44px] mt-1 text-xs rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditingExpense(null)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={editSubmitting}
                  className="min-h-[44px] px-5 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white"
                >
                  {editSubmitting ? 'Updating...' : 'Save Invoice'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
