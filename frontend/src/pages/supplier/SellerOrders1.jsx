import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import DashboardLayout from '../../components/layout/DashboardLayout';
import LogoutConfirmDialog from '../../components/ui/LogoutConfirmDialog';
import supplierApiService, { clearAuthSession, getCurrentSupplier } from '../../services/supplierApiService';
import { auth } from '../../utils/firebase';
import { signOut } from 'firebase/auth';
import { toast } from 'sonner';
import {
  SUPPLIER_MENU,
  SUPPLIER_ROLES,
  getStoredSupplierSubRole,
  getSupplierMenuForRole,
  isTabAllowedForRole,
} from './supplierNavConfig';
import {
  ShoppingCart,
  Search,
  RefreshCw,
  Clock,
  CheckCircle2,
  Truck,
  XCircle,
  Package,
  Eye,
  IndianRupee,
  Filter,
  X,
  User,
  MapPin,
  Calendar,
  AlertCircle,
  Printer,
  Volume2,
  VolumeX,
  Radio,
  Sparkles,
  BellRing,
  Download,
  FileSpreadsheet
} from 'lucide-react';
import OrderPrintSlipModal from '../../components/admin/orders/OrderPrintSlipModal';
import SupplierPickupManifestModal from '../../components/supplier/orders/SupplierPickupManifestModal';
import OrderDetailModal from '../../components/supplier/orders/OrderDetailModal';
import {
  playOrderChime,
  playTestChime,
  stopOrderChime,
  isSoundAlertEnabled,
  setSoundAlertEnabled,
  subscribeChimeState,
} from '../../utils/orderSoundChime';
import { exportOrdersToCsv } from '../../utils/csvExport';

const STATUS_OPTIONS = [
  { id: 'ALL', label: 'All Orders' },
  { id: 'ORDERED', label: 'New / Ordered' },
  { id: 'CONFIRMED', label: 'Confirmed' },
  { id: 'SHIPPED', label: 'Shipped' },
  { id: 'DELIVERED', label: 'Delivered' },
  { id: 'CANCELLED', label: 'Cancelled' },
];

export default function SellerOrders1({ onNavigate, embedded = false, onNavigateTab }) {
  const navigate = useNavigate();

  const handleNav = useCallback((path) => {
    if (onNavigate) onNavigate(path);
    else navigate(path);
  }, [onNavigate, navigate]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [orders, setOrders] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [profile, setProfile] = useState(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [currentSubRole, setCurrentSubRole] = useState(getStoredSupplierSubRole);

  useEffect(() => {
    const handleRole = (e) => setCurrentSubRole(e?.detail || getStoredSupplierSubRole());
    window.addEventListener('supplier_subrole_changed', handleRole);
    return () => window.removeEventListener('supplier_subrole_changed', handleRole);
  }, []);

  const isAllowed = isTabAllowedForRole('orders', currentSubRole);
  const currentRoleCfg = SUPPLIER_ROLES[currentSubRole] || SUPPLIER_ROLES.OWNER;

  // Selected Order for Detail Modal
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [printOrder, setPrintOrder] = useState(null);
  const [manifestModalOpen, setManifestModalOpen] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // Multi-Order Batch Selection & Bulk Actions
  const [selectedOrderIds, setSelectedOrderIds] = useState(new Set());
  const [isBatchPrinting, setIsBatchPrinting] = useState(false);
  const [isBulkUpdating, setIsBulkUpdating] = useState(false);

  // Real-Time Radar & Sound Chime Alert States
  const [soundEnabled, setSoundEnabled] = useState(isSoundAlertEnabled);
  const [isChimeRinging, setIsChimeRinging] = useState(false);
  const [radarActive, setRadarActive] = useState(true);
  const [lastRadarPing, setLastRadarPing] = useState(null);
  const [newlyArrivedIds, setNewlyArrivedIds] = useState(new Set());
  const knownOrderIdsRef = useRef(new Set());
  const isFirstLoadRef = useRef(true);

  // Subscribe to chime ringing state (turns ON on order receive, auto-shuts OFF in 3-4s)
  useEffect(() => {
    return subscribeChimeState((state) => {
      setIsChimeRinging(state);
    });
  }, []);

  // Load real orders from backend (supports manual refresh & silent radar polling)
  const loadOrders = useCallback(async (isRefresh = false, isSilentRadar = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      else if (!isSilentRadar) setLoading(true);

      const [ordersRes, profRes] = await Promise.allSettled([
        supplierApiService.fetchSupplierOrders(),
        supplierApiService.fetchSupplierProfile(),
      ]);

      if (ordersRes.status === 'fulfilled' && ordersRes.value) {
        const ordData =
          ordersRes.value.data ||
          ordersRes.value.orders ||
          (Array.isArray(ordersRes.value) ? ordersRes.value : []);

        // Check for new incoming orders during radar ping
        if (isFirstLoadRef.current) {
          ordData.forEach((o) => knownOrderIdsRef.current.add(o.id));
          isFirstLoadRef.current = false;
        } else {
          const freshIncoming = ordData.filter(
            (o) => !knownOrderIdsRef.current.has(o.id)
          );

          if (freshIncoming.length > 0) {
            // Play Real-Time Melodic Order Chime
            playOrderChime();

            // Track newly arrived IDs to highlight in table
            setNewlyArrivedIds((prev) => {
              const next = new Set(prev);
              freshIncoming.forEach((o) => next.add(o.id));
              return next;
            });

            // Prominent Toast Notification
            const topOrder = freshIncoming[0];
            const displayId = String(topOrder.id).slice(-8).toUpperCase();
            const orderAmt = Number(topOrder.totalAmount || 0).toLocaleString('en-IN');
            toast.success(
              `🔔 New Order Received! #${displayId} (₹${orderAmt})`,
              {
                duration: 9000,
                description: `${freshIncoming.length > 1 ? `+${freshIncoming.length - 1} more order(s). ` : ''}Fulfill promptly to maintain high seller rating.`,
                action: {
                  label: 'View Order',
                  onClick: () => setSelectedOrder(topOrder),
                },
              }
            );

            // Add to known IDs
            freshIncoming.forEach((o) => knownOrderIdsRef.current.add(o.id));
          }
        }

        setOrders(ordData);
        setLastRadarPing(new Date());
      } else if (!isSilentRadar) {
        setOrders([]);
      }

      if (profRes.status === 'fulfilled' && profRes.value) {
        setProfile(profRes.value);
      } else if (!isSilentRadar) {
        setProfile(getCurrentSupplier());
      }

      if (isRefresh) {
        toast.success('Live supplier orders updated');
      }
    } catch (err) {
      if (!isSilentRadar) {
        console.error('Error loading orders:', err);
        toast.error('Failed to load orders from server');
      }
    } finally {
      if (!isSilentRadar) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  // Real-Time Background Radar Polling (Every 8 seconds)
  useEffect(() => {
    if (!radarActive) return;

    const interval = setInterval(() => {
      loadOrders(false, true); // silent radar ping
    }, 8000);

    return () => clearInterval(interval);
  }, [radarActive, loadOrders]);

  // Real-Time 0ms Cross-Tab Broadcast for Orders Placed in Same Browser
  useEffect(() => {
    let bc;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        bc = new BroadcastChannel('mshoppy_order_events');
        bc.onmessage = (event) => {
          if (event.data?.type === 'ORDER_PLACED') {
            playOrderChime();
            toast.info(`🔔 New incoming order placed! (#${event.data?.orderId || 'Live'})`);
            loadOrders(false, true);
          }
        };
      }
    } catch (_) {}

    return () => {
      try {
        if (bc) bc.close();
      } catch (_) {}
    };
  }, [loadOrders]);

  const toggleSoundAlert = () => {
    if (isChimeRinging) {
      stopOrderChime();
      return;
    }
    const nextState = !soundEnabled;
    setSoundEnabled(nextState);
    setSoundAlertEnabled(nextState);
    if (nextState) {
      playTestChime();
      toast.success('🔔 Order Sound Chime Enabled! Test chime playing (turns off in 3.5s).');
    } else {
      toast.info('🔕 Order Sound Chime Muted');
    }
  };

  const toggleRadar = () => {
    const nextState = !radarActive;
    setRadarActive(nextState);
    if (nextState) {
      toast.success('📡 Live Order Radar Activated (15s auto-check)');
      loadOrders(false, true);
    } else {
      toast.info('⏸️ Live Order Radar Paused');
    }
  };

  const handleExportOrders = () => {
    const listToExport = filteredOrders.length > 0 ? filteredOrders : orders;
    if (listToExport.length === 0) {
      toast.error('No orders available to export');
      return;
    }
    const count = exportOrdersToCsv(listToExport, supplierDisplayName);
    toast.success(`Exported ${count} order(s) to CSV spreadsheet!`);
  };

  const handleTabChange = (tabId) => {
    if (onNavigateTab) return onNavigateTab(tabId);
    const item = SUPPLIER_MENU.find((m) => m.id === tabId);
    if (item?.path) handleNav(item.path);
  };

  const performLogout = async () => {
    try {
      if (supplierApiService?.logoutSupplier) await supplierApiService.logoutSupplier().catch(() => {});
      if (auth) await signOut(auth).catch(() => {});
    } catch (err) {
      console.warn(err);
    } finally {
      clearAuthSession();
      toast.success('Logged out successfully');
      handleNav('/supplier/auth/login');
    }
  };

  // Update real order status via API (supports per-item or order-level update)
  const handleStatusChange = async (orderId, newStatus, orderItemId = null) => {
    setIsUpdatingStatus(true);
    try {
      const updated = await supplierApiService.updateOrderStatus(orderId, newStatus, orderItemId);
      setOrders((prev) =>
        prev.map((ord) => {
          if (ord.id !== orderId) return ord;
          const updatedItems = (ord.items || []).map((it) => {
            if (!orderItemId || it.id === orderItemId) {
              return { ...it, itemStatus: newStatus };
            }
            return it;
          });
          return {
            ...ord,
            orderStatus: updated?.orderStatus || newStatus,
            items: updatedItems,
          };
        })
      );
      if (selectedOrder && selectedOrder.id === orderId) {
        setSelectedOrder((prev) => {
          const updatedItems = (prev.items || []).map((it) => {
            if (!orderItemId || it.id === orderItemId) {
              return { ...it, itemStatus: newStatus };
            }
            return it;
          });
          return {
            ...prev,
            orderStatus: updated?.orderStatus || newStatus,
            items: updatedItems,
          };
        });
      }
      toast.success(
        orderItemId
          ? `Item status updated to ${newStatus}`
          : `Order #${orderId.slice(-6).toUpperCase()} status updated to ${newStatus}`
      );
    } catch (err) {
      console.error('Failed to update status:', err);
      toast.error(err.message || 'Failed to update order status');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  // Batch Handover Handler (Marks all ready orders in manifest as SHIPPED)
  const handleBatchHandover = async (orderIds = []) => {
    try {
      await Promise.all(
        orderIds.map((id) => supplierApiService.updateOrderStatus(id, 'SHIPPED').catch(() => {}))
      );
      loadOrders(true);
    } catch (err) {
      console.warn('Batch handover error:', err);
    }
  };

  // Toggle single order selection
  const handleToggleSelectOrder = (id) => {
    setSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Toggle select all filtered orders
  const handleToggleSelectAll = () => {
    if (selectedOrderIds.size === filteredOrders.length && filteredOrders.length > 0) {
      setSelectedOrderIds(new Set());
    } else {
      setSelectedOrderIds(new Set(filteredOrders.map((o) => o.id)));
    }
  };

  // Batch Print 4x6 Labels (Single consolidated PDF)
  const handleBatchPrintLabels = async () => {
    const ids = Array.from(selectedOrderIds);
    if (ids.length === 0) {
      toast.error('Please select at least one order to print labels.');
      return;
    }
    try {
      setIsBatchPrinting(true);
      toast.info(`Generating consolidated 4x6 thermal labels for ${ids.length} orders...`);
      await supplierApiService.downloadBatchShippingLabels(ids);
      toast.success(`Successfully downloaded single combined PDF with ${ids.length} shipping labels!`);
    } catch (err) {
      console.error('Batch print error:', err);
      toast.error(err.message || 'Failed to download batch shipping labels');
    } finally {
      setIsBatchPrinting(false);
    }
  };

  // Bulk Mark as Shipped
  const handleBulkMarkShipped = async () => {
    const ids = Array.from(selectedOrderIds);
    if (ids.length === 0) {
      toast.error('Please select at least one order to mark as shipped.');
      return;
    }
    try {
      setIsBulkUpdating(true);
      const res = await supplierApiService.bulkUpdateSupplierOrderStatus(ids, 'SHIPPED');
      toast.success(res.message || `Successfully marked ${ids.length} orders as SHIPPED with AWB tracking!`);
      setSelectedOrderIds(new Set());
      await loadOrders(true);
    } catch (err) {
      console.error('Bulk ship error:', err);
      toast.error(err.message || 'Failed to bulk update orders to shipped');
    } finally {
      setIsBulkUpdating(false);
    }
  };

  // Bulk Confirm
  const handleBulkConfirm = async () => {
    const ids = Array.from(selectedOrderIds);
    if (ids.length === 0) return;
    try {
      setIsBulkUpdating(true);
      const res = await supplierApiService.bulkUpdateSupplierOrderStatus(ids, 'CONFIRMED');
      toast.success(res.message || `Successfully confirmed ${ids.length} orders!`);
      setSelectedOrderIds(new Set());
      await loadOrders(true);
    } catch (err) {
      console.error('Bulk confirm error:', err);
      toast.error(err.message || 'Failed to bulk confirm orders');
    } finally {
      setIsBulkUpdating(false);
    }
  };

  // Filter orders dynamically
  const filteredOrders = orders.filter((order) => {
    const status = (order.orderStatus || order.status || '').toUpperCase();
    const statusMatch = selectedStatus === 'ALL' || status === selectedStatus;

    const query = searchQuery.toLowerCase();
    const idMatch = (order.id || '').toLowerCase().includes(query);
    const userMatch = (order.user?.fullName || order.customerName || '').toLowerCase().includes(query);
    const itemMatch = (order.items || []).some((item) =>
      (item.product?.title || item.productTitle || '').toLowerCase().includes(query)
    );

    return statusMatch && (idMatch || userMatch || itemMatch);
  });

  // Calculate real metrics
  const totalOrdersCount = orders.length;
  const pendingOrdersCount = orders.filter((o) =>
    ['ORDERED', 'PENDING', 'CONFIRMED'].includes((o.orderStatus || o.status || '').toUpperCase())
  ).length;
  const shippedOrdersCount = orders.filter((o) =>
    ['SHIPPED', 'OUT_FOR_DELIVERY'].includes((o.orderStatus || o.status || '').toUpperCase())
  ).length;
  const deliveredOrdersCount = orders.filter((o) =>
    ['DELIVERED', 'COMPLETED'].includes((o.orderStatus || o.status || '').toUpperCase())
  ).length;

  const supplierDisplayName = profile?.storeName || profile?.fullName || profile?.name || 'Verified Supplier';

  const mainContent = (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
        {/* Header */}
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-100 shadow-sm">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold tracking-wide uppercase mb-1">
              <ShoppingCart className="w-3.5 h-3.5" />
              Live Order Fulfillment
            </div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Orders & Dispatch
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Review received customer orders, confirm stock allocations, and update package shipping statuses in real-time.
            </p>
          </div>

          {/* Real-time Order Radar & Sound Chime Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Live Radar Status & Toggle Button */}
            <button
              type="button"
              onClick={toggleRadar}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl border text-xs font-bold transition active:scale-95 cursor-pointer ${
                radarActive
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
              }`}
              title={
                radarActive
                  ? `Live Radar Active: Polling every 15s ${lastRadarPing ? `(Last ping: ${lastRadarPing.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })})` : ''}`
                  : 'Radar Paused (Click to resume)'
              }
            >
              <span className="relative flex h-2.5 w-2.5">
                {radarActive && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                )}
                <span
                  className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                    radarActive ? 'bg-emerald-500' : 'bg-slate-400'
                  }`}
                ></span>
              </span>
              <Radio className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{radarActive ? 'Live Radar (8s)' : 'Radar Paused'}</span>
              <span className="sm:hidden">{radarActive ? 'Radar' : 'Off'}</span>
            </button>

            {/* Sound Chime Toggle Button */}
            <button
              type="button"
              onClick={toggleSoundAlert}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl border text-xs font-bold transition active:scale-95 cursor-pointer ${
                isChimeRinging
                  ? 'bg-rose-500 border-rose-600 text-white animate-pulse shadow-md shadow-rose-500/30'
                  : soundEnabled
                  ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                  : 'bg-slate-50 border-slate-200 text-slate-400 hover:bg-slate-100'
              }`}
              title={
                isChimeRinging
                  ? 'Chime Ringing Now! (Click to stop immediately, or auto-stops in 3-4s)'
                  : soundEnabled
                  ? 'Sound Chime is ON: Melodic bell rings on incoming orders (Click to test/mute)'
                  : 'Sound Chime is MUTED (Click to enable)'
              }
            >
              {isChimeRinging ? (
                <>
                  <Volume2 className="w-4 h-4 text-white animate-bounce" />
                  <span className="font-extrabold">Ringing (3s)... Stop</span>
                </>
              ) : soundEnabled ? (
                <>
                  <Volume2 className="w-4 h-4 text-indigo-600" />
                  <span className="hidden sm:inline">Chime ON (3.5s)</span>
                  <span className="sm:hidden">Chime ON</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-4 h-4 text-slate-400" />
                  <span className="hidden sm:inline">Chime Muted</span>
                  <span className="sm:hidden">Muted</span>
                </>
              )}
            </button>

            {/* Export CSV Button */}
            <button
              type="button"
              onClick={handleExportOrders}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl border border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs transition active:scale-95 cursor-pointer"
              title="Download orders report in CSV / Excel spreadsheet format for GST and CA accounting"
            >
              <Download className="w-4 h-4 text-indigo-600" />
              <span className="hidden sm:inline">Export CSV</span>
            </button>

            {/* Logistics Pickup Manifest (Step 4 Handover) */}
            <button
              type="button"
              onClick={() => setManifestModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 font-bold text-xs transition active:scale-95 cursor-pointer shadow-2xs"
              title="Generate and print logistics courier pickup manifest handover sheet"
            >
              <Truck className="w-4 h-4 text-emerald-600" />
              <span>Pickup Manifest</span>
            </button>

            {/* Manual Sync Button */}
            <button
              type="button"
              onClick={() => loadOrders(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl border border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs transition active:scale-95 cursor-pointer disabled:opacity-50"
              title="Manually synchronize orders immediately"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Sync Orders</span>
            </button>
          </div>
        </div>

        {/* Real Order Metric Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-xs">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Orders</span>
            <p className="text-2xl font-black text-slate-900 mt-1">{loading ? '...' : totalOrdersCount}</p>
            <span className="text-[11px] text-slate-500">All received orders</span>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-amber-100 shadow-xs">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600">Pending Dispatch</span>
            <p className="text-2xl font-black text-amber-700 mt-1">{loading ? '...' : pendingOrdersCount}</p>
            <span className="text-[11px] text-amber-600 font-medium">Ready for fulfillment</span>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-blue-100 shadow-xs">
            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">In Transit</span>
            <p className="text-2xl font-black text-blue-700 mt-1">{loading ? '...' : shippedOrdersCount}</p>
            <span className="text-[11px] text-blue-600 font-medium">Shipped with logistics</span>
          </div>

          <div className="bg-white p-5 rounded-2xl border border-emerald-100 shadow-xs">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600">Delivered</span>
            <p className="text-2xl font-black text-emerald-700 mt-1">{loading ? '...' : deliveredOrdersCount}</p>
            <span className="text-[11px] text-emerald-600 font-medium">Fulfilled successfully</span>
          </div>
        </div>

        {/* Toolbar: Search & Status Filter */}
        <div className="bg-white p-4 rounded-3xl border border-slate-100 shadow-sm flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="relative w-full md:w-80">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search by Order ID, customer, item..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-11 pl-10 pr-4 text-xs font-medium rounded-2xl border border-slate-200 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none transition bg-slate-50/50"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="overflow-x-auto w-full md:w-auto">
            <div className="bg-slate-100 p-1 rounded-2xl flex items-center text-xs font-bold whitespace-nowrap">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSelectedStatus(opt.id)}
                  className={`px-3 py-1.5 rounded-xl transition cursor-pointer ${
                    selectedStatus === opt.id
                      ? 'bg-white text-indigo-700 shadow-xs font-black'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Orders Table */}
        <div className="bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden">
          {loading ? (
            <div className="p-8 space-y-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-16 bg-slate-50 rounded-2xl animate-pulse" />
              ))}
            </div>
          ) : filteredOrders.length === 0 ? (
            /* REAL EMPTY STATE */
            <div className="py-16 px-6 text-center flex flex-col items-center justify-center space-y-3">
              <div className="w-16 h-16 rounded-3xl bg-indigo-50 text-indigo-600 flex items-center justify-center shadow-inner">
                <ShoppingCart className="w-8 h-8 opacity-80" />
              </div>
              <div className="max-w-md">
                <h3 className="text-base font-bold text-slate-800">
                  {searchQuery || selectedStatus !== 'ALL'
                    ? 'No Orders Found For Current Filter'
                    : 'No Orders Received Yet'}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  {searchQuery || selectedStatus !== 'ALL'
                    ? 'Try selecting a different status filter or clearing your search query.'
                    : 'When customers or dropship resellers place orders for items in your inventory catalog, they will appear here.'}
                </p>
              </div>

              {searchQuery || selectedStatus !== 'ALL' ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedStatus('ALL');
                  }}
                  className="mt-2 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
                >
                  Clear Filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleNav('/supplier-inventory1')}
                  className="mt-2 inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-indigo-600 text-white text-xs font-bold shadow-md shadow-indigo-600/20 hover:bg-indigo-700 transition"
                >
                  <Package className="w-4 h-4" />
                  <span>Check Inventory Products</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/70 text-slate-400 font-semibold uppercase tracking-wider border-b border-slate-100">
                    <th className="py-4 px-3 w-10 text-center">
                      <input
                        type="checkbox"
                        title="Select all filtered orders"
                        checked={filteredOrders.length > 0 && selectedOrderIds.size === filteredOrders.length}
                        onChange={handleToggleSelectAll}
                        className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                      />
                    </th>
                    <th className="py-4 px-4">Order ID & Logistics</th>
                    <th className="py-4 px-4">Customer</th>
                    <th className="py-4 px-4">Ordered Items</th>
                    <th className="py-4 px-4">Total Amount</th>
                    <th className="py-4 px-4">Fulfillment Status</th>
                    <th className="py-4 px-5 text-right">Quick Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredOrders.map((ord) => {
                    const status = (ord.orderStatus || ord.status || 'ORDERED').toUpperCase();
                    const isDelivered = status === 'DELIVERED';
                    const isShipped = status === 'SHIPPED';
                    const isConfirmed = status === 'CONFIRMED';
                    const isCancelled = status === 'CANCELLED';

                    const itemsList = ord.items || [];
                    const firstItem = itemsList[0];
                    const itemTitle = firstItem?.product?.title || firstItem?.productTitle || 'Catalog Product';
                    const itemsCount = itemsList.length || 1;

                    const shippingAwb = ord.shippingAddress?.awb || ord.shippingAddress?.trackingNumber;
                    const shippingCourier = ord.shippingAddress?.courierPartner || ord.shippingAddress?.courier;
                    const isSelected = selectedOrderIds.has(ord.id);

                    return (
                      <tr key={ord.id} className={`hover:bg-slate-50/60 transition-colors group ${isSelected ? 'bg-indigo-50/40' : ''}`}>
                        <td className="py-4 px-3 text-center">
                          <input
                            type="checkbox"
                            title={`Select order #${String(ord.id).slice(-8).toUpperCase()}`}
                            checked={isSelected}
                            onChange={() => handleToggleSelectOrder(ord.id)}
                            className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                          />
                        </td>
                        <td className="py-4 px-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-slate-900 block text-xs">
                              #{String(ord.id).slice(-8).toUpperCase()}
                            </span>
                            {newlyArrivedIds.has(ord.id) && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500 text-white text-[9px] font-black uppercase tracking-wider animate-pulse shadow-xs">
                                <Sparkles className="w-2.5 h-2.5" />
                                <span>NEW</span>
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-400 font-medium block">
                            {ord.createdAt ? new Date(ord.createdAt).toLocaleDateString('en-IN') : 'Recent'}
                          </span>
                          {/* Courier Partner & AWB Tracking Badge */}
                          {shippingAwb && (
                            <div className="mt-1 flex items-center gap-1 flex-wrap">
                              <span className="inline-flex items-center gap-1 font-mono text-[9px] font-bold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded border border-indigo-100" title={`AWB Tracking: ${shippingAwb}`}>
                                <Truck className="w-2.5 h-2.5 text-indigo-600 shrink-0" />
                                <span>{shippingAwb}</span>
                              </span>
                              {shippingCourier && (
                                <span className="text-[9px] text-slate-400 font-medium truncate max-w-[120px]" title={shippingCourier}>
                                  {shippingCourier}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-4 px-4">
                          <div className="font-bold text-slate-800">
                            {ord.user?.fullName || ord.customerName || 'Customer'}
                          </div>
                          <span className="text-[11px] text-slate-400 font-mono">
                            {ord.user?.phone || 'Verified Buyer'}
                          </span>
                        </td>

                        <td className="py-4 px-4 max-w-[200px]">
                          <p className="font-medium text-slate-800 truncate">{itemTitle}</p>
                          {itemsCount > 1 && (
                            <span className="text-[10px] text-indigo-600 font-bold bg-indigo-50 px-1.5 py-0.5 rounded">
                              +{itemsCount - 1} more items
                            </span>
                          )}
                        </td>

                        <td className="py-4 px-4 font-black text-slate-900 text-sm">
                          ₹{Number(ord.totalAmount || ord.price || 0).toLocaleString('en-IN')}
                        </td>

                        <td className="py-4 px-4">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold ${
                              isDelivered
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : isShipped
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : isConfirmed
                                ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                : isCancelled
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {status}
                          </span>
                        </td>

                        <td className="py-4 px-5 text-right">
                          <div className="inline-flex items-center gap-2">
                            {/* Action dropdown or quick step */}
                            {status === 'ORDERED' && (
                              <button
                                type="button"
                                disabled={isUpdatingStatus}
                                onClick={() => handleStatusChange(ord.id, 'CONFIRMED')}
                                className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs transition cursor-pointer"
                              >
                                Confirm
                              </button>
                            )}

                            {status === 'CONFIRMED' && (
                              <button
                                type="button"
                                disabled={isUpdatingStatus}
                                onClick={() => handleStatusChange(ord.id, 'SHIPPED')}
                                className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-xs transition cursor-pointer"
                              >
                                Ship Order
                              </button>
                            )}

                            {status === 'SHIPPED' && (
                              <button
                                type="button"
                                disabled={isUpdatingStatus}
                                onClick={() => handleStatusChange(ord.id, 'DELIVERED')}
                                className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-xs transition cursor-pointer"
                              >
                                Mark Delivered
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => setSelectedOrder(ord)}
                              className="p-1.5 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-100 border border-slate-200 transition cursor-pointer"
                              title="View Order Details"
                            >
                              <Eye className="w-4 h-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setPrintOrder(ord)}
                              className="p-1.5 rounded-xl text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 border border-indigo-200 transition cursor-pointer"
                              title="Print Shipping Label & AWB Barcode"
                            >
                              <Printer className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Sticky Floating Bulk Action Bar (Meesho Batch Operations) */}
        {selectedOrderIds.size > 0 && (
          <div className="sticky bottom-6 z-40 mx-auto max-w-4xl bg-slate-900/95 backdrop-blur-md text-white px-5 py-3.5 rounded-2xl shadow-2xl border border-slate-700 flex flex-wrap items-center justify-between gap-3 animate-in fade-in slide-in-from-bottom-4 duration-200">
            <div className="flex items-center gap-3">
              <span className="px-3 py-1 rounded-full bg-indigo-500 text-white text-xs font-black shadow-xs">
                {selectedOrderIds.size} Selected
              </span>
              <span className="text-xs text-slate-300 hidden sm:inline">
                Batch operations for high-volume order dispatch
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Batch Print 4x6 Labels (Single consolidated PDF) */}
              <button
                type="button"
                disabled={isBatchPrinting}
                onClick={handleBatchPrintLabels}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-bold text-xs transition shadow-md shadow-indigo-600/30 cursor-pointer disabled:opacity-50"
                title="Download single combined PDF with 4x6 thermal shipping labels for all selected orders"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{isBatchPrinting ? 'Generating PDF...' : 'Batch Print 4x6 Labels (Single PDF)'}</span>
              </button>

              {/* Bulk Ship */}
              <button
                type="button"
                disabled={isBulkUpdating}
                onClick={handleBulkMarkShipped}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 active:scale-95 text-white font-bold text-xs transition shadow-md shadow-blue-600/30 cursor-pointer disabled:opacity-50"
                title="Assign AWB & Mark all selected orders as SHIPPED"
              >
                <Truck className="w-3.5 h-3.5" />
                <span>{isBulkUpdating ? 'Updating...' : 'Bulk Ship'}</span>
              </button>

              {/* Bulk Confirm */}
              <button
                type="button"
                disabled={isBulkUpdating}
                onClick={handleBulkConfirm}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 font-bold text-xs transition border border-slate-700 cursor-pointer"
                title="Confirm all selected orders"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Confirm</span>
              </button>

              {/* Pickup Manifest */}
              <button
                type="button"
                onClick={() => setManifestModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-amber-300 font-bold text-xs transition border border-slate-700 cursor-pointer"
                title="Open Logistics Courier Handover Manifest"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Manifest</span>
              </button>

              {/* Deselect All */}
              <button
                type="button"
                onClick={() => setSelectedOrderIds(new Set())}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                title="Clear selection"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Detailed Order Modal */}
        <OrderDetailModal
          order={selectedOrder}
          onClose={() => setSelectedOrder(null)}
          handleStatusChange={handleStatusChange}
          isUpdatingStatus={isUpdatingStatus}
          onPrintSlip={(ord) => {
            setSelectedOrder(null);
            setPrintOrder(ord);
          }}
        />

        {/* Printable Shipping Label & Barcode Modal (Step 3) */}
        {printOrder && (
          <OrderPrintSlipModal
            order={printOrder}
            onClose={() => setPrintOrder(null)}
          />
        )}

        {/* Logistics Pickup Manifest Handover Modal (Step 4) */}
        <SupplierPickupManifestModal
          isOpen={manifestModalOpen}
          onClose={() => setManifestModalOpen(false)}
          orders={orders}
          supplierProfile={profile}
          onConfirmHandover={handleBatchHandover}
        />
      </div>
  );

  if (embedded) {
    if (!isAllowed) {
      return (
        <div className="max-w-2xl mx-auto my-10 bg-white rounded-2xl border border-rose-200 p-8 shadow-lg text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto text-2xl">
            🛡️
          </div>
          <h3 className="text-xl font-black text-slate-900">
            Access Restricted: Orders & Dispatch Desk
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Your role <strong className="text-slate-900 font-bold">{currentRoleCfg.label}</strong> does not have permission to view customer orders, print shipping labels, or perform courier handovers.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => onNavigateTab ? onNavigateTab('staff') : handleNav('/seller-web-dashboard1?tab=staff')}
              className="px-5 py-2.5 rounded-xl bg-[#b7004d] text-white font-bold text-xs hover:bg-[#92003d] transition cursor-pointer shadow-xs"
            >
              Open RBAC & Staff Management
            </button>
          </div>
        </div>
      );
    }
    return mainContent;
  }

  return (
    <DashboardLayout
      menuItems={getSupplierMenuForRole(currentSubRole)}
      activeTab="orders"
      onTabChange={handleTabChange}
      roleName={`SUPPLIER • ${currentRoleCfg.shortLabel}`}
      userName={supplierDisplayName}
      onLogout={() => setShowLogoutConfirm(true)}
    >
      {!isAllowed ? (
        <div className="max-w-2xl mx-auto my-10 bg-white rounded-2xl border border-rose-200 p-8 shadow-lg text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mx-auto text-2xl">
            🛡️
          </div>
          <h3 className="text-xl font-black text-slate-900">
            Access Restricted: Orders & Dispatch Desk
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Your role <strong className="text-slate-900 font-bold">{currentRoleCfg.label}</strong> does not have permission to view customer orders, print shipping labels, or perform courier handovers.
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => handleNav('/seller-web-dashboard1?tab=staff')}
              className="px-5 py-2.5 rounded-xl bg-[#b7004d] text-white font-bold text-xs hover:bg-[#92003d] transition cursor-pointer shadow-xs"
            >
              Open RBAC & Staff Management
            </button>
          </div>
        </div>
      ) : (
        mainContent
      )}

      <LogoutConfirmDialog
        isOpen={showLogoutConfirm}
        setIsOpen={setShowLogoutConfirm}
        roleLabel="Supplier"
        onConfirm={performLogout}
      />
    </DashboardLayout>
  );
}
