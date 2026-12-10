import { useState } from 'react';
import { useSelector } from 'react-redux';
import DashboardLayout from '../../components/layout/DashboardLayout';
import AdminLogisticsManagement from '../../components/admin/logistics/AdminLogisticsManagement';
import { useLogout } from '../../hooks/useLogout';
import {
  PackagePlus,
  Truck,
  Bike,
  FileStack,
  AlertTriangle,
  Calculator,
  FileText,
  Boxes,
  Car,
  Receipt,
} from 'lucide-react';

const LOGISTICS_SIDEBAR = [
  { id: 'overview', label: 'Hub Fulfillment', icon: PackagePlus },
  { id: 'shipments', label: 'Shipments & Labels', icon: Truck },
  { id: 'warehouseStock', label: 'Warehouse Stock / Bins', icon: Boxes },
  { id: 'fleet', label: 'Fleet Vehicles', icon: Car },
  { id: 'expenses', label: 'Freight Reconciliation', icon: Receipt },
  { id: 'runsheets', label: 'Riders, DRS & Cash', icon: Bike },
  { id: 'manifests', label: 'Manifests & Pickups', icon: FileStack },
  { id: 'ndr', label: 'NDR Exception Desk', icon: AlertTriangle },
  { id: 'rates', label: 'Rates, PINs & Hubs', icon: Calculator },
  { id: 'documents', label: 'Documents Vault', icon: FileText },
];

export default function StandaloneLogisticsPanel() {
  const [activeTab, setActiveTab] = useState('runsheets');
  const user = useSelector((state) => state.user?.currentUser);
  const handleLogout = useLogout('/logistics/login');

  const managerName = user?.fullName || user?.email?.split('@')[0] || 'Hub Manager';

  return (
    <DashboardLayout
      menuItems={LOGISTICS_SIDEBAR}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      roleName="LOGISTICS HUB"
      userName={managerName}
      pageTitle="MShoppy Express — Standalone Logistics Control Tower"
      pageSubtitle="Hub Runsheets (DRS), Courier Rider KYC, OTP Deliveries & COD Cash Reconciliation"
      onLogout={handleLogout}
    >
      <AdminLogisticsManagement initialTab={activeTab} onTabChange={setActiveTab} />
    </DashboardLayout>
  );
}
