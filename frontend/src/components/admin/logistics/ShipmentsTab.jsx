import { useState } from 'react';
import { Card, CardContent } from '../../ui/card';
import { Button } from '../../ui/button';
import FilterBar from '../../common/FilterBar';
import ShipmentStatusBadge from './ShipmentStatusBadge';
import { Eye, Printer, FileStack, CheckSquare, Square, Truck, Boxes } from 'lucide-react';
import SplitPackagesModal from './SplitPackagesModal';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';
import { exportToCsv } from '../../../utils/csvExporter';

const SHIPMENT_TABS = [
  { id: 'ALL', label: 'All Shipments' },
  { id: 'READY_FOR_DISPATCH', label: 'Ready Dispatch' },
  { id: 'IN_TRANSIT', label: 'In Transit' },
  { id: 'OUT_FOR_DELIVERY', label: 'Out For Delivery' },
  { id: 'DELIVERY_ATTEMPTED', label: 'NDR / Attempted' },
  { id: 'DELIVERED', label: 'Delivered' },
  { id: 'RTO_INITIATED', label: 'RTO' },
];

export default function ShipmentsTab({
  shipments = [],
  loading,
  refreshing,
  statusFilter,
  onStatusFilterChange,
  searchTerm,
  onSearchChange,
  onRefresh,
  onSelectShipment,
}) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [manifestBusy, setManifestBusy] = useState(false);
  const [labelBusyId, setLabelBusyId] = useState(null);
  const [splittingShipment, setSplittingShipment] = useState(null);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === shipments.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(shipments.map((s) => s.id));
    }
  };

  const handleQuickLabel = async (s) => {
    try {
      setLabelBusyId(s.id);
      const res = await logisticsApi.generateLabel(s.id);
      if (res.success) {
        toast.success(`Label generated for ${s.awbNumber}`);
        const url = res.data?.fileUrl || res.document?.fileUrl;
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to generate label');
    } finally {
      setLabelBusyId(null);
    }
  };

  const handleBulkManifest = async () => {
    if (selectedIds.length === 0) return;
    const picked = shipments.filter((s) => selectedIds.includes(s.id));
    const first = picked[0];
    if (!first?.warehouseId || !first?.partnerId) {
      toast.error('Selected shipments must belong to an assigned warehouse and courier partner.');
      return;
    }

    const sameLot = picked.every((s) => s.warehouseId === first.warehouseId && s.partnerId === first.partnerId);
    if (!sameLot) {
      toast.warning('Please select shipments from the same Warehouse & Courier Partner for a single handover manifest.');
      return;
    }

    try {
      setManifestBusy(true);
      const res = await logisticsApi.generateManifest({
        warehouseId: first.warehouseId,
        partnerId: first.partnerId,
        shipmentIds: selectedIds,
      });
      if (res.success) {
        toast.success(`Handover Manifest ${res.data?.manifest?.manifestNumber} generated!`);
        const url = res.data?.document?.fileUrl;
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
        setSelectedIds([]);
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create dispatch manifest');
    } finally {
      setManifestBusy(false);
    }
  };

  const handleExportCsv = () => {
    exportToCsv({
      data: shipments,
      filename: `logistics_shipments_${statusFilter.toLowerCase()}`,
      columns: [
        { key: 'shipmentNumber', label: 'Shipment ID' },
        { key: 'awbNumber', label: 'AWB Number' },
        { key: 'orderId', label: 'Order ID' },
        { key: 'status', label: 'Status' },
        { key: 'partner.name', label: 'Courier Partner' },
        { key: 'warehouse.name', label: 'Origin Hub' },
        { key: 'paymentMethod', label: 'Payment' },
        { key: 'codAmount', label: 'COD Amount' },
        { key: 'billableWeightKg', label: 'Billable Wt (kg)' },
        { key: 'estimatedShippingCost', label: 'Freight (₹)' },
      ],
    });
  };

  return (
    <div className="space-y-4">
      <FilterBar
        searchPlaceholder="Search by Shipment ID, AWB Number, or Order ID..."
        searchValue={searchTerm}
        onSearchChange={onSearchChange}
        tabs={SHIPMENT_TABS}
        activeTab={statusFilter}
        onTabChange={onStatusFilterChange}
        totalCount={shipments.length}
        countLabel="Shipments"
        onRefresh={onRefresh}
        refreshing={refreshing}
        onExport={handleExportCsv}
        exportLabel="Export Shipments"
      />

      {selectedIds.length > 0 && (
        <div className="p-3 rounded-2xl bg-pink-50 border border-pink-200 flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs font-bold text-[#b7004d]">
            {selectedIds.length} shipment(s) selected for batch handover
          </span>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setSelectedIds([])} className="text-xs rounded-xl">
              Clear Selection
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={manifestBusy}
              onClick={handleBulkManifest}
              className="text-xs rounded-xl bg-[#b7004d] hover:bg-[#96003f] text-white gap-1.5"
            >
              <FileStack className="w-3.5 h-3.5" />
              {manifestBusy ? 'Creating Manifest...' : 'Generate Handover Manifest PDF'}
            </Button>
          </div>
        </div>
      )}

      <Card className="border border-gray-100 shadow-xs overflow-hidden">
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
                <th className="p-3.5 w-10">
                  <button type="button" onClick={toggleSelectAll} className="text-gray-500 hover:text-[#b7004d] cursor-pointer">
                    {shipments.length > 0 && selectedIds.length === shipments.length ? (
                      <CheckSquare className="w-4 h-4 text-[#b7004d]" />
                    ) : (
                      <Square className="w-4 h-4" />
                    )}
                  </button>
                </th>
                <th className="p-3.5">Shipment / AWB</th>
                <th className="p-3.5">Carrier & Hub</th>
                <th className="p-3.5">Destination</th>
                <th className="p-3.5">Weight & Cost</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    Loading shipments...
                  </td>
                </tr>
              ) : shipments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-gray-400">
                    <Truck className="w-8 h-8 mx-auto mb-2 opacity-30" />
                    No shipments found matching your filters. Dispatch orders from the Fulfillment Queue tab!
                  </td>
                </tr>
              ) : (
                shipments.map((s) => {
                  const addr =
                    typeof s.shippingAddressSnapshot === 'object' && s.shippingAddressSnapshot !== null
                      ? s.shippingAddressSnapshot
                      : {};
                  const checked = selectedIds.includes(s.id);
                  return (
                    <tr key={s.id} className={`hover:bg-gray-50/70 transition-colors ${checked ? 'bg-pink-50/30' : ''}`}>
                      <td className="p-3.5">
                        <button type="button" onClick={() => toggleSelect(s.id)} className="text-gray-400 hover:text-[#b7004d] cursor-pointer">
                          {checked ? <CheckSquare className="w-4 h-4 text-[#b7004d]" /> : <Square className="w-4 h-4" />}
                        </button>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-gray-900">{s.shipmentNumber}</div>
                        <div className="font-mono text-[11px] text-[#b7004d] font-semibold">AWB: {s.awbNumber || 'Pending'}</div>
                        <div className="text-[11px] text-gray-400">Order #{s.orderId?.slice(0, 8)}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">{s.partner?.name || 'Unassigned'}</div>
                        <div className="text-[11px] text-gray-500">{s.warehouse?.name || 'Hub'}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">{addr.fullName || addr.name || 'Buyer'}</div>
                        <div className="text-[11px] text-gray-500">
                          {addr.city || 'City'}, {addr.state || ''} - {addr.pincode || addr.pin || ''}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-gray-800">{s.billableWeightKg} kg</div>
                        <div className="text-[11px] text-gray-500">
                          Freight: ₹{s.estimatedShippingCost} • {s.paymentMethod === 'COD' ? `COD ₹${s.codAmount}` : 'PREPAID'}
                        </div>
                        {(s.totalPackages > 1 || (Array.isArray(s.packages) && s.packages.length > 0)) && (
                          <div className="text-[10px] font-bold text-[#b7004d] mt-0.5">
                            {s.packages?.length || s.totalPackages} Carton(s)
                          </div>
                        )}
                      </td>
                      <td className="p-3.5">
                        <ShipmentStatusBadge status={s.status} />
                      </td>
                      <td className="p-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setSplittingShipment(s)}
                            className="min-h-[44px] px-2.5 text-[11px] rounded-lg gap-1"
                            title="Split or inspect multi-package cartons"
                          >
                            <Boxes className="w-3.5 h-3.5" />
                            Split Packages
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={labelBusyId === s.id}
                            onClick={() => handleQuickLabel(s)}
                            className="min-h-[44px] px-2.5 text-[11px] rounded-lg gap-1"
                            title="Generate 4x6 Thermal Label"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Label
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => onSelectShipment(s.id)}
                            className="min-h-[44px] px-2.5 text-[11px] rounded-lg bg-gray-900 hover:bg-gray-800 text-white gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Track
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

      {splittingShipment && (
        <SplitPackagesModal
          shipment={splittingShipment}
          onClose={() => setSplittingShipment(null)}
          onUpdated={() => onRefresh?.()}
        />
      )}
    </div>
  );
}
