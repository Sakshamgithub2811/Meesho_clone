import React from 'react';
import StatCard from '../../common/StatCard';
import { PackageCheck, Truck, CheckCircle2, AlertTriangle, Warehouse, IndianRupee } from 'lucide-react';

export default function LogisticsStatsGrid({ kpis = {} }) {
  const {
    totalShipments = 0,
    unfulfilledOrdersCount = 0,
    readyToShip = 0,
    inTransit = 0,
    delivered = 0,
    ndrOrRto = 0,
    openNdrCount = 0,
    activeWarehouses = 0,
    activePartners = 0,
    totalEstimatedFreight = 0,
  } = kpis;

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
      <StatCard
        title="Total Shipments"
        value={totalShipments}
        icon={PackageCheck}
        color="pink"
        subtitle={`${readyToShip} ready for dispatch`}
      />
      <StatCard
        title="Awaiting Dispatch"
        value={unfulfilledOrdersCount}
        icon={Warehouse}
        color="amber"
        subtitle={`${activeWarehouses} active hubs`}
      />
      <StatCard
        title="In Transit"
        value={inTransit}
        icon={Truck}
        color="blue"
        subtitle={`${activePartners} active carriers`}
      />
      <StatCard
        title="Delivered"
        value={delivered}
        icon={CheckCircle2}
        color="emerald"
        subtitle="POD & COD synced"
      />
      <StatCard
        title="NDR / RTO Alerts"
        value={ndrOrRto}
        icon={AlertTriangle}
        color="amber"
        subtitle={`${openNdrCount} open NDR cases`}
      />
      <StatCard
        title="Freight Spend"
        value={`₹${Number(totalEstimatedFreight || 0).toLocaleString('en-IN')}`}
        icon={IndianRupee}
        color="indigo"
        subtitle="Est. shipping charges"
      />
    </div>
  );
}
