const STATUS_STYLES = {
  ORDER_CONFIRMED: 'bg-slate-100 text-slate-700 border-slate-200',
  AWAITING_FULFILLMENT: 'bg-amber-50 text-amber-700 border-amber-200',
  READY_FOR_DISPATCH: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  PICKUP_SCHEDULED: 'bg-sky-50 text-sky-700 border-sky-200',
  PICKED_UP: 'bg-blue-50 text-blue-700 border-blue-200',
  IN_TRANSIT: 'bg-blue-100 text-blue-800 border-blue-200',
  IN_TRANSIT_RETURN: 'bg-purple-100 text-purple-800 border-purple-200',
  REACHED_DESTINATION_HUB: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  OUT_FOR_DELIVERY: 'bg-purple-50 text-purple-700 border-purple-200',
  DELIVERED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  DELIVERY_ATTEMPTED: 'bg-orange-50 text-orange-700 border-orange-200',
  DELIVERY_FAILED: 'bg-red-50 text-red-700 border-red-200',
  QC_REJECTED: 'bg-rose-100 text-rose-800 border-rose-200',
  RTO_INITIATED: 'bg-rose-50 text-rose-700 border-rose-200',
  RTO_IN_TRANSIT: 'bg-rose-100 text-rose-800 border-rose-200',
  RETURNED_TO_WAREHOUSE: 'bg-gray-100 text-gray-700 border-gray-300',
  CANCELLED: 'bg-red-50 text-red-600 border-red-200',
};

export default function ShipmentStatusBadge({ status }) {
  const key = String(status || 'ORDER_CONFIRMED').toUpperCase();
  const classes = STATUS_STYLES[key] || 'bg-gray-100 text-gray-700 border-gray-200';
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${classes}`}>
      {key.replace(/_/g, ' ')}
    </span>
  );
}
