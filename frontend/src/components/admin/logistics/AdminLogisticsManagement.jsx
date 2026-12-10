import { useState, useEffect, useCallback } from 'react';
import {
  Truck,
  PackagePlus,
  FileStack,
  AlertTriangle,
  Calculator,
  FileText,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  Clock,
  Bike,
  Boxes,
  Car,
  Receipt,
  Download,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { auth } from '../../../utils/firebase';
import { useSelector } from 'react-redux';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

import LogisticsStatsGrid from './LogisticsStatsGrid';
import ShipmentsTab from './ShipmentsTab';
import ShipmentDetailDrawer from './ShipmentDetailDrawer';
import FulfillmentModal from './FulfillmentModal';
import ManifestsPickupsTab from './ManifestsPickupsTab';
import NdrDeskTab from './NdrDeskTab';
import RateCalculatorPincodeTab from './RateCalculatorPincodeTab';
import RunsheetsRidersTab from './RunsheetsRidersTab';
import WarehouseStockTab from './WarehouseStockTab';
import FleetVehiclesTab from './FleetVehiclesTab';
import FreightReconciliationTab from './FreightReconciliationTab';

const SUB_TABS = [
  { id: 'overview', label: 'Fulfillment & Overview', icon: PackagePlus },
  { id: 'shipments', label: 'Shipments & Tracking', icon: Truck },
  { id: 'warehouseStock', label: 'Warehouse Stock / Bins', icon: Boxes },
  { id: 'fleet', label: 'Fleet Vehicles', icon: Car },
  { id: 'expenses', label: 'Freight Reconciliation', icon: Receipt },
  { id: 'runsheets', label: 'Riders & Runsheets (DRS)', icon: Bike },
  { id: 'manifests', label: 'Manifests & Pickups', icon: FileStack },
  { id: 'ndr', label: 'NDR Exception Desk', icon: AlertTriangle },
  { id: 'rates', label: 'Rates, PINs & Hubs', icon: Calculator },
  { id: 'documents', label: 'Documents Vault', icon: FileText },
];

export default function AdminLogisticsManagement({ initialTab = 'overview', onTabChange }) {
  const currentUser = useSelector((state) => state.user?.currentUser);

  const [subTab, setSubTab] = useState(initialTab);
  const [lastInitialTab, setLastInitialTab] = useState(initialTab);
  if (initialTab && initialTab !== lastInitialTab) {
    setLastInitialTab(initialTab);
    setSubTab(initialTab);
  }
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [dashboard, setDashboard] = useState({ kpis: {}, statusBreakdown: {}, recentEvents: [] });
  const [pendingOrders, setPendingOrders] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [manifests, setManifests] = useState([]);
  const [pickups, setPickups] = useState([]);
  const [ndrQueue, setNdrQueue] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [partners, setPartners] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [riders, setRiders] = useState([]);
  const [runsheets, setRunsheets] = useState([]);

  // Shipment Filters
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  // Active Modals / Drawers
  const [fulfillingOrder, setFulfillingOrder] = useState(null);
  const [selectedShipmentId, setSelectedShipmentId] = useState(null);
  const [exportingOverviewCsv, setExportingOverviewCsv] = useState(false);

  const handleExportLogisticsCsv = async () => {
    try {
      setExportingOverviewCsv(true);
      await logisticsApi.exportFreightExpensesCsv();
      toast.success('Logistics reconciliation CSV exported.');
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Failed to export logistics CSV');
    } finally {
      setExportingOverviewCsv(false);
    }
  };

  const fetchAllLogisticsData = useCallback(
    async (isManual = false) => {
      try {
        if (isManual) setRefreshing(true);
        else setLoading(true);

        const [
          dashRes,
          ordersRes,
          shipRes,
          manifestRes,
          pickupRes,
          ndrRes,
          whRes,
          partnerRes,
          docRes,
          ridersRes,
          runsheetsRes,
        ] = await Promise.allSettled([
          logisticsApi.getDashboard(),
          logisticsApi.getPendingOrders(),
          logisticsApi.getShipments({
            status: statusFilter !== 'ALL' ? statusFilter : undefined,
            search: searchTerm.trim() || undefined,
          }),
          logisticsApi.getManifests(),
          logisticsApi.getPickups(),
          logisticsApi.getNdrQueue(),
          logisticsApi.getWarehouses(),
          logisticsApi.getPartners(),
          logisticsApi.getAllDocuments(),
          logisticsApi.getRiders(),
          logisticsApi.getRunsheets(),
        ]);

        if (dashRes.status === 'fulfilled' && dashRes.value?.success) {
          setDashboard(dashRes.value.data || { kpis: {}, recentEvents: [] });
        }
        if (ordersRes.status === 'fulfilled' && ordersRes.value?.success) {
          setPendingOrders(ordersRes.value.data || []);
        }
        if (shipRes.status === 'fulfilled' && shipRes.value?.success) {
          setShipments(shipRes.value.data || []);
        }
        if (manifestRes.status === 'fulfilled' && manifestRes.value?.success) {
          const mData = manifestRes.value.data;
          setManifests(Array.isArray(mData?.manifests) ? mData.manifests : Array.isArray(mData) ? mData : []);
        }
        if (pickupRes.status === 'fulfilled' && pickupRes.value?.success) {
          setPickups(pickupRes.value.data || []);
        }
        if (ndrRes.status === 'fulfilled' && ndrRes.value?.success) {
          setNdrQueue(ndrRes.value.data || []);
        }
        if (whRes.status === 'fulfilled' && whRes.value?.success) {
          setWarehouses(whRes.value.data || []);
        }
        if (partnerRes.status === 'fulfilled' && partnerRes.value?.success) {
          setPartners(partnerRes.value.data || []);
        }
        if (docRes.status === 'fulfilled' && docRes.value?.success) {
          setDocuments(docRes.value.data || []);
        }
        if (ridersRes.status === 'fulfilled' && ridersRes.value?.success) {
          setRiders(ridersRes.value.data || []);
        }
        if (runsheetsRes.status === 'fulfilled' && runsheetsRes.value?.success) {
          setRunsheets(runsheetsRes.value.data || []);
        }

        if (isManual) {
          toast.success('Supply Chain Command Center Synced');
        }
      } catch (err) {
        console.error('[AdminLogisticsManagement] Load error:', err);
        toast.error('Failed to sync logistics telemetry');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [statusFilter, searchTerm]
  );

  useEffect(() => {
    let timer = null;
    if (auth.currentUser || currentUser?.id) {
      timer = setTimeout(() => {
        fetchAllLogisticsData();
      }, 0);
    }
    const unsub = auth.onAuthStateChanged((u) => {
      if (u) fetchAllLogisticsData();
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [fetchAllLogisticsData, currentUser?.id]);

  return (
    <div className="space-y-6">
      {/* 1. Live KPI Summary Strip */}
      <LogisticsStatsGrid kpis={dashboard?.kpis} />

      {/* 2. Sub-Module Navigation Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-2.5 rounded-2xl border border-gray-100 shadow-xs">
        <div className="flex flex-wrap gap-1.5">
          {SUB_TABS.map((t) => {
            const Icon = t.icon;
            const isActive = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setSubTab(t.id);
                  onTabChange?.(t.id);
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-[#b7004d] text-white shadow-xs'
                    : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{t.label}</span>
                {t.id === 'overview' && pendingOrders.length > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${isActive ? 'bg-white/20 text-white' : 'bg-pink-100 text-[#b7004d]'}`}>
                    {pendingOrders.length}
                  </span>
                )}
                {t.id === 'ndr' && (dashboard?.kpis?.openNdrCount || 0) > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${isActive ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-800'}`}>
                    {dashboard.kpis.openNdrCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={handleExportLogisticsCsv}
            disabled={exportingOverviewCsv}
            className="min-h-[44px] px-3.5 rounded-xl text-xs border-emerald-300 text-emerald-700 bg-emerald-50/70 hover:bg-emerald-100 gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {exportingOverviewCsv ? 'Exporting...' : 'Export Logistics CSV'}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => fetchAllLogisticsData(true)}
            disabled={refreshing}
            className="min-h-[44px] px-3.5 rounded-xl text-xs gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Sync Control Tower
          </Button>
        </div>
      </div>

      {/* 3. Active Sub-Tab Views */}
      {subTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Pending Fulfillment Orders Queue */}
          <Card className="lg:col-span-2 border border-gray-100 shadow-xs">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm font-extrabold flex items-center gap-2">
                  <PackagePlus className="w-4 h-4 text-[#b7004d]" /> Orders Pending Shipment Creation ({pendingOrders.length})
                </CardTitle>
                <p className="text-xs text-gray-500 mt-0.5">
                  Confirmed customer orders awaiting AWB generation & warehouse assignment.
                </p>
              </div>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase">
                    <th className="p-3.5">Order ID</th>
                    <th className="p-3.5">Customer & Destination</th>
                    <th className="p-3.5">Items / Value</th>
                    <th className="p-3.5 text-right">Dispatch Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs">
                  {pendingOrders.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-10 text-center text-gray-400">
                        <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-emerald-400" />
                        All confirmed orders have active shipments!
                      </td>
                    </tr>
                  ) : (
                    pendingOrders.slice(0, 15).map((o) => {
                      const addr = typeof o.shippingAddress === 'object' && o.shippingAddress !== null ? o.shippingAddress : {};
                      return (
                        <tr key={o.id} className="hover:bg-gray-50/70">
                          <td className="p-3.5">
                            <div className="font-mono font-bold text-gray-900">#{o.id.slice(0, 8)}</div>
                            <div className="text-[11px] text-gray-400">{new Date(o.createdAt).toLocaleDateString('en-IN')}</div>
                          </td>
                          <td className="p-3.5">
                            <div className="font-semibold text-gray-800">{addr.fullName || o.user?.fullName || 'Buyer'}</div>
                            <div className="text-[11px] text-gray-500">
                              {addr.city || 'City'}, {addr.state || ''} - {addr.pincode || addr.pin || 'PIN N/A'}
                            </div>
                          </td>
                          <td className="p-3.5">
                            <div className="font-bold text-gray-900">₹{Number(o.totalAmount || 0).toLocaleString('en-IN')}</div>
                            <div className="text-[11px] text-gray-500">
                              {o.paymentMethod} • {o.items?.length || 1} SKU(s)
                            </div>
                          </td>
                          <td className="p-3.5 text-right">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => setFulfillingOrder(o)}
                              className="min-h-[44px] px-3 rounded-xl text-[11px] bg-[#b7004d] hover:bg-[#96003f] text-white"
                            >
                              Create Shipment
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {/* Live Tracking Milestone Feed */}
          <Card className="border border-gray-100 shadow-xs">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-extrabold flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-600" /> Live Carrier Scan Feed
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 max-h-[440px] overflow-y-auto">
              {(dashboard?.recentEvents || []).length === 0 ? (
                <p className="text-xs text-gray-400 py-8 text-center">No recent tracking scans recorded yet.</p>
              ) : (
                dashboard.recentEvents.map((ev) => (
                  <div key={ev.id} className="p-3 rounded-2xl bg-gray-50 border border-gray-100 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-gray-900">{ev.shipment?.awbNumber || ev.shipment?.shipmentNumber}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                        {ev.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-gray-600">{ev.description}</p>
                    <div className="text-[10px] text-gray-400">
                      📍 {ev.location || 'Hub'} • {new Date(ev.eventTime).toLocaleString('en-IN')}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {subTab === 'shipments' && (
        <ShipmentsTab
          shipments={shipments}
          loading={loading}
          refreshing={refreshing}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
          onRefresh={() => fetchAllLogisticsData(true)}
          onSelectShipment={(id) => setSelectedShipmentId(id)}
        />
      )}

      {subTab === 'warehouseStock' && (
        <WarehouseStockTab
          warehouses={warehouses}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'fleet' && (
        <FleetVehiclesTab
          warehouses={warehouses}
          riders={riders}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'expenses' && (
        <FreightReconciliationTab
          shipments={shipments}
          manifests={manifests}
          partners={partners}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'runsheets' && (
        <RunsheetsRidersTab
          riders={riders}
          runsheets={runsheets}
          shipments={shipments}
          warehouses={warehouses}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'manifests' && (
        <ManifestsPickupsTab
          manifests={manifests}
          pickups={pickups}
          warehouses={warehouses}
          partners={partners}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'ndr' && (
        <NdrDeskTab
          attempts={ndrQueue}
          onRefresh={() => fetchAllLogisticsData(true)}
          onOpenShipment={(id) => setSelectedShipmentId(id)}
        />
      )}

      {subTab === 'rates' && (
        <RateCalculatorPincodeTab
          warehouses={warehouses}
          partners={partners}
          onRefresh={() => fetchAllLogisticsData(true)}
        />
      )}

      {subTab === 'documents' && (
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#b7004d]" /> Cloud Shipping Labels & Manifests Vault ({documents.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50/80 border-b border-gray-100 text-[11px] font-bold text-gray-500 uppercase">
                  <th className="p-3.5">Document Type</th>
                  <th className="p-3.5">Reference (AWB / Manifest)</th>
                  <th className="p-3.5">Bucket / Size</th>
                  <th className="p-3.5">Created At</th>
                  <th className="p-3.5 text-right">PDF Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {documents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-10 text-center text-gray-400">
                      No documents generated yet. Generate a 4×6 label or handover manifest from the Shipments tab.
                    </td>
                  </tr>
                ) : (
                  documents.map((d) => (
                    <tr key={d.id} className="hover:bg-gray-50/60">
                      <td className="p-3.5 font-bold text-gray-900">{d.documentType.replace(/_/g, ' ')}</td>
                      <td className="p-3.5 font-mono text-gray-700">
                        {d.shipment?.awbNumber || d.shipment?.shipmentNumber || d.manifest?.manifestNumber || d.id.slice(0, 8)}
                      </td>
                      <td className="p-3.5 text-gray-500">
                        {d.bucketName} ({d.fileSizeKb || 1} KB)
                      </td>
                      <td className="p-3.5 text-gray-500">{new Date(d.createdAt).toLocaleString('en-IN')}</td>
                      <td className="p-3.5 text-right">
                        <a
                          href={d.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold text-[#b7004d] hover:underline"
                        >
                          View PDF <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* 4. Interactive Modals & Drawers */}
      {fulfillingOrder && (
        <FulfillmentModal
          order={fulfillingOrder}
          warehouses={warehouses}
          partners={partners}
          onClose={() => setFulfillingOrder(null)}
          onCreated={() => fetchAllLogisticsData(true)}
        />
      )}

      {selectedShipmentId && (
        <ShipmentDetailDrawer
          shipmentId={selectedShipmentId}
          onClose={() => setSelectedShipmentId(null)}
          onUpdated={() => fetchAllLogisticsData()}
        />
      )}
    </div>
  );
}
