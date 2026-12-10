import { API_V1_BASE } from '../../config/apiConfig';
import React from 'react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { auth } from '../../utils/firebase';

export default function OrderTrackingModal({
  order,
  onClose,
  onCancelRequest,
  onDownloadInvoice,
  onToast,
  getTrackingTimeline,
}) {
  const navigate = useNavigate();
  const reduxUser = useSelector((state) => state.user?.currentUser);

  const st = (order?.orderStatus || order?.status || 'ORDERED').toUpperCase();
  const isReturned = st === 'RETURNED' || st === 'RETURN_REQUESTED';
  const isDelivered = !isReturned && st === 'DELIVERED';
  const isCancelled = !isReturned && st === 'CANCELLED';
  const isShipped = !isReturned && st === 'SHIPPED';
  const isOutForDelivery = !isReturned && st === 'OUT_FOR_DELIVERY';
  const isOrdered = !isReturned && (st === 'ORDERED' || st === 'CONFIRMED' || st === 'PROCESSING');
  const isCancellable = (isOrdered || isShipped) && !isReturned;
  const isPrepaid = (order?.paymentMethod || '').toUpperCase() !== 'COD';

  const returnData = React.useMemo(() => {
    return order?.returnRequest || null;
  }, [order]);

  const primaryItem = order?.items?.[0] || {};
  const product = primaryItem.product || {};
  const image = order?.image || product.images?.[0] || product.image || '';
  const productName = order?.productName || product.title || (order?.items?.length > 1 ? `${order.items.length} Order Items` : 'Catalog Order');
  const size = order?.size || primaryItem.size || '';
  const price = Number(order?.price ?? order?.totalAmount ?? 0);

  const orderDate = order?.createdAt ? new Date(order.createdAt) : new Date(0);

  const addr = (typeof order?.shippingAddress === 'object' && order?.shippingAddress !== null)
    ? order.shippingAddress
    : {};

  const realCourier = addr.courier || addr.courierPartner || '';
  const realAwb = addr.awb || addr.trackingNumber || '';
  const realTrackingUrl = addr.trackingUrl || '';

  const defaultTimeline = {
    trackingPartner: realCourier ? `${realCourier} ${realAwb ? `(AWB: ${realAwb})` : ''}` : 'Standard Delivery',
    placedDateStr: orderDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
    shippedDateStr: addr.shippedAt ? new Date(addr.shippedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : orderDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
    expectedDeliveryStr: addr.estimatedDelivery ? new Date(addr.estimatedDelivery).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Soon',
    events: {
      placed: `${orderDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} • Order placed & confirmed`,
      processed: 'Seller processed item',
      pickedUp: realCourier ? `Picked up by ${realCourier}` : 'Dispatched by seller',
      arrived1: 'In transit to delivery hub',
      left: 'In transit to doorstep',
    }
  };
  const track = (order && getTrackingTimeline ? getTrackingTimeline(order) : null) || defaultTimeline;

  const copyToClipboard = (text, msg = 'Copied to clipboard!') => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text);
    }
    if (onToast) onToast(msg);
  };

  // Authoritative Delivery OTP from LogisticsShipment (never fabricate client-side hashes)
  const shipment = React.useMemo(() => {
    if (order?.shipment) return order.shipment;
    if (Array.isArray(order?.logisticsShipments)) {
      return (
        order.logisticsShipments.find(
          (s) => s && !s.isDeleted && !s.isReverse && (!s.shipmentType || s.shipmentType === 'FORWARD')
        ) || null
      );
    }
    return null;
  }, [order]);

  const deliveryOtp = order?.deliveryOtp || order?.shipment?.deliveryOtp || shipment?.deliveryOtp || null;
  const returnPickupOtp = returnData?.otp || returnData?.pickupOtp || null;

  const isPickupToday = Boolean(
    (returnData?.slot || '').toLowerCase().includes('today')
  );

  const customerEmail = React.useMemo(() => {
    // 1. Check logged-in user in Redux
    if (reduxUser?.email && !reduxUser.email.endsWith('@customer.meesho')) {
      return reduxUser.email;
    }
    // 2. Check Firebase Auth current session
    if (auth?.currentUser?.email) {
      return auth.currentUser.email;
    }
    // 3. Check localStorage customer session
    try {
      const u = localStorage.getItem('mshoppy_customer_user');
      if (u) {
        const parsed = JSON.parse(u);
        if (parsed.email && !parsed.email.endsWith('@customer.meesho')) return parsed.email;
      }
    } catch {
      // ignore storage parse failure
    }
    // 4. Check Redux persist root
    try {
      const persistStr = localStorage.getItem('persist:root');
      if (persistStr) {
        const parsedRoot = JSON.parse(persistStr);
        if (parsedRoot.user) {
          const uObj = JSON.parse(parsedRoot.user);
          if (uObj.currentUser?.email && !uObj.currentUser.email.endsWith('@customer.meesho')) {
            return uObj.currentUser.email;
          }
        }
      }
    } catch {
      // ignore persist parse failure
    }
    // 5. Check order shipping address
    const rawAddr = order?.shippingAddress;
    if (rawAddr) {
      const parsedAddr = typeof rawAddr === 'string' ? JSON.parse(rawAddr) : rawAddr;
      if (parsedAddr?.email) return parsedAddr.email;
    }
    return order?.user?.email || '';
  }, [reduxUser, order]);

  // Automated silent OTP email dispatch as soon as order is OUT_FOR_DELIVERY (Prepaid only)
  const autoSentRef = React.useRef(false);

  React.useEffect(() => {
    if (order?.id && isOutForDelivery && deliveryOtp && isPrepaid && customerEmail && !autoSentRef.current) {
      const storageKey = `otp_email_sent_${order.id}_${deliveryOtp}`;
      if (!sessionStorage.getItem(storageKey)) {
        autoSentRef.current = true;
        sessionStorage.setItem(storageKey, 'true');
        (async () => {
          const token =
            localStorage.getItem('mshoppy_customer_token') ||
            localStorage.getItem('token') ||
            (auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '');
          return fetch(`${API_V1_BASE}/orders/send-otp-email`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              orderId: order.id,
              otp: deliveryOtp,
              type: 'DELIVERY',
              email: customerEmail,
              recipientName: order.shippingAddress?.name || 'Customer',
              slotLabel: `Today by 8:00 PM (${track?.expectedDeliveryStr || 'Today'})`
            })
          });
        })()
          .then((r) => r.json())
          .then((data) => {
            if (data.success && onToast) {
              onToast(`Delivery OTP automatically sent to ${customerEmail} 📧`);
            }
          })
          .catch((err) => console.error('Silent OTP auto-dispatch error:', err));
      }
    }
  }, [isOutForDelivery, isPrepaid, customerEmail, order?.id, order?.shippingAddress?.name, deliveryOtp, track?.expectedDeliveryStr, onToast]);

  if (!order) return null;

  return (
    <div className="fixed inset-0 z-[9990] bg-black/60 backdrop-blur-sm flex justify-center items-end sm:items-center animate-in fade-in duration-200">
      <div className="bg-white w-full sm:max-w-xl max-h-[92vh] sm:max-h-[88vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom sm:zoom-in-95 duration-200">
        
        {/* App Bar / Header */}
        <div className="bg-white border-b border-slate-100 px-4 py-3.5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-800 transition-colors cursor-pointer text-lg font-bold"
              aria-label="Back"
            >
              ✕
            </button>
            <h2 className="text-base sm:text-lg font-black text-slate-900">
              {isReturned ? 'Return Tracking & Milestones' : 'Order Tracking & Milestones'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                if (onClose) onClose();
                navigate(`/support-center?orderId=${order.id}`);
              }}
              className="text-xs font-bold text-slate-700 border border-slate-200 px-3 py-1 rounded-full hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Help
            </button>
            <button
              onClick={() => copyToClipboard(order.id, 'Order ID copied!')}
              className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              title="Copy Order ID"
            >
              📋
            </button>
          </div>
        </div>

        {/* Product Info Strip */}
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/50 shrink-0">
          <div className="flex items-start gap-3.5">
            <img
              src={image}
              alt={productName}
              className="w-16 h-20 sm:w-20 sm:h-24 object-cover rounded-xl border border-slate-200 bg-white shrink-0 shadow-sm"
            />
            <div className="flex-1 min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 line-clamp-2 leading-snug">
                {productName}
              </h3>
              <p className="text-xs text-slate-500 font-semibold mt-1">
                {size ? <>Size: <span className="text-slate-800">{size}</span> • </> : null}<span className="text-[#b7004d] font-bold">₹{price.toLocaleString('en-IN')}</span>
              </p>
              <div className="flex items-center gap-2 mt-2">
                <span className="text-xs font-bold text-slate-600 font-mono">
                  Order #{order.id?.slice(0, 14)}
                </span>
                <button
                  onClick={() => copyToClipboard(order.id, 'Order ID copied!')}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer text-xs"
                  title="Copy Order ID"
                >
                  [Copy]
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Delivery / Return OTP & Window Card */}
        {isReturned ? (
          <div className="mx-5 mt-4 p-3.5 bg-gradient-to-r from-rose-50 via-pink-50 to-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-3 shadow-xs shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-pink-100 text-[#9f0038] flex items-center justify-center font-black text-xl shrink-0">
                🛡️
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-black uppercase tracking-wider text-[#9f0038]">
                    Doorstep Return Handover OTP
                  </span>
                  <span className="text-[9px] bg-pink-200 text-[#9f0038] font-extrabold px-2 py-0.5 rounded-full">
                    {isPickupToday ? 'Keep Ready for Courier' : 'Scheduled'}
                  </span>
                </div>
                {isPickupToday ? (
                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                    {returnPickupOtp ? (
                      <>
                        <span className="text-lg font-black tracking-widest text-[#9f0038] font-mono">
                          {returnPickupOtp}
                        </span>
                        <button
                          onClick={() => copyToClipboard(String(returnPickupOtp), 'Return OTP copied to clipboard! 📋')}
                          className="text-[10px] text-[#9f0038] font-bold hover:underline cursor-pointer flex items-center gap-0.5 bg-white border border-rose-200 px-2 py-0.5 rounded-md"
                        >
                          <span>Copy</span>
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] font-extrabold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md">
                        Pending dispatch
                      </span>
                    )}
                    {customerEmail && (
                      <span className="text-[10px] text-emerald-800 font-semibold flex items-center gap-1 bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-md">
                        <span>✓</span> Emailed to {customerEmail}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="mt-1 text-[11px] text-slate-700 font-medium">
                    <p className="font-bold flex items-center gap-1 text-slate-800">
                      <span>🔒</span> OTP will be sent on pickup day ({returnData?.slot || 'Scheduled Day'})
                    </p>
                  </div>
                )}

                <p className="text-[10px] text-slate-600 mt-1 leading-snug">
                  🕒 Pickup Slot: <strong className="text-slate-800">{returnData?.slot || 'Today'}</strong> • Courier: Shadowfax Logistics
                </p>
                <p className="text-[10px] text-emerald-700 font-semibold mt-0.5 flex items-center gap-1">
                  <span>⚠️</span> Share this OTP with courier partner only upon item handover
                </p>
              </div>
            </div>
          </div>
        ) : !isCancelled && !isDelivered && (
          isOutForDelivery ? (
            isPrepaid || deliveryOtp ? (
              <div className="mx-5 mt-4 p-3.5 bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-200/80 rounded-2xl flex items-center justify-between gap-3 shadow-xs shrink-0 animate-in fade-in">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center font-black text-xl shrink-0">
                    🔐
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-black uppercase tracking-wider text-emerald-900">
                        {isPrepaid ? 'Prepaid Delivery OTP' : 'Doorstep Delivery OTP'}
                      </span>
                      <span className="text-[9px] bg-emerald-200/70 text-emerald-900 font-extrabold px-2 py-0.5 rounded-full">
                        Out for Delivery • Share with Driver
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      {deliveryOtp ? (
                        <>
                          <span className="text-lg font-black tracking-widest text-slate-900 font-mono">
                            {deliveryOtp}
                          </span>
                          <button
                            onClick={() => copyToClipboard(String(deliveryOtp), 'Delivery OTP copied to clipboard! 📋')}
                            className="text-[10px] text-emerald-800 font-bold hover:underline cursor-pointer flex items-center gap-0.5 bg-emerald-100/60 px-2 py-0.5 rounded-md"
                          >
                            <span>Copy</span>
                          </button>
                          {customerEmail && (
                            <span className="text-[10px] text-emerald-800 font-semibold flex items-center gap-1 bg-white border border-emerald-200 px-2 py-0.5 rounded-md shadow-2xs">
                              <span>✓</span> Emailed to {customerEmail}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-[11px] font-extrabold text-amber-800 bg-amber-100 border border-amber-200 px-2.5 py-0.5 rounded-md">
                          Pending dispatch
                        </span>
                      )}
                    </div>

                    <p className="text-[10px] text-slate-600 mt-1 leading-snug">
                      🕒 Delivery Window: <strong className="text-slate-800">9:00 AM – 8:00 PM</strong> • Delivery Today
                    </p>
                    <p className="text-[10px] text-emerald-700 font-semibold mt-0.5 flex items-center gap-1">
                      <span>📲</span> {deliveryOtp ? 'Share this 4-digit OTP with your delivery partner at doorstep' : 'OTP will appear here once courier hub assigns your delivery PIN'}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mx-5 mt-4 p-3.5 bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 border border-amber-200/80 rounded-2xl flex items-center justify-between gap-3 shadow-xs shrink-0 animate-in fade-in">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-700 flex items-center justify-center font-black text-xl shrink-0">
                    💵
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-black uppercase tracking-wider text-amber-900">
                        Cash on Delivery (COD)
                      </span>
                      <span className="text-[9px] bg-amber-200/70 text-amber-900 font-extrabold px-2 py-0.5 rounded-full">
                        Out for Delivery Today
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <span className="text-sm font-black text-slate-900">
                        Amount to Pay: <strong className="text-[#b7004d]">₹{price.toLocaleString('en-IN')}</strong>
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-600 mt-1 leading-snug">
                      🕒 Keep exact cash or UPI ready for the courier partner at doorstep.
                    </p>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="mx-5 mt-4 p-3 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center gap-3 shadow-2xs shrink-0">
              <div className="w-9 h-9 rounded-xl bg-slate-200/60 text-slate-600 flex items-center justify-center font-bold text-lg shrink-0">
                {isPrepaid ? '🔒' : '💵'}
              </div>
              <div className="text-xs flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-slate-800 text-[11px]">
                    {isPrepaid ? 'Prepaid Delivery OTP Security' : 'Cash on Delivery Verification'}
                  </p>
                  <span className="text-[10px] font-extrabold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md">
                    {deliveryOtp || 'Pending dispatch'}
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 mt-0.5 leading-relaxed">
                  {isPrepaid
                    ? 'Delivery OTP will be generated & sent to your email/SMS only when package is Out For Delivery.'
                    : `Please keep ₹${price.toLocaleString('en-IN')} cash or UPI ready at the time of delivery.`}
                </p>
              </div>
            </div>
          )
        )}

        {/* Detailed Vertical Timeline */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-6 flex-1 text-xs">
          {isReturned ? (
            <div className="space-y-6">
              {/* Return Step 1 */}
              <div className="flex gap-4 relative">
                <div className="flex flex-col items-center">
                  <div className="w-4 h-4 rounded-full bg-emerald-600 shrink-0 mt-0.5 shadow-sm" />
                  <div className="w-0.5 flex-1 my-1 bg-amber-500" />
                </div>
                <div className="flex-1 pb-4">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <h4 className="font-extrabold text-sm text-slate-900">Return Request Submitted</h4>
                    <span className="text-slate-500 font-semibold">
                      {returnData?.requestedAt ? new Date(returnData.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'Done'}
                    </span>
                  </div>
                  <div className="mt-2 pl-1 text-slate-600 font-medium">
                    <p className="text-slate-800 font-semibold">Return &amp; Refund Request Accepted</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">Item requested for reverse collection &amp; 100% refund.</p>
                  </div>
                </div>
              </div>

              {/* Return Step 2 */}
              <div className="flex gap-4 relative">
                <div className="flex flex-col items-center">
                  <div className="w-4 h-4 rounded-full bg-amber-500 shrink-0 mt-0.5 shadow-sm animate-pulse" />
                  <div className="w-0.5 flex-1 my-1 bg-slate-200" />
                </div>
                <div className="flex-1 pb-4">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <h4 className="font-extrabold text-sm text-slate-900">Courier Partner Assigned</h4>
                    <span className="text-amber-700 font-bold bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                      Scheduled
                    </span>
                  </div>
                  <div className="mt-2 pl-1 text-slate-600 font-medium">
                    <p className="text-slate-800 font-semibold">Shadowfax Logistics assigned for doorstep pickup</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Collection slot: <strong>{returnData?.slot || 'Today'}</strong>. Keep item tags and packaging intact.
                    </p>
                  </div>
                </div>
              </div>

              {/* Return Step 3 */}
              <div className="flex gap-4 relative">
                <div className="flex flex-col items-center">
                  <div className="w-4 h-4 rounded-full border-2 border-slate-300 bg-white shrink-0 mt-0.5" />
                  <div className="w-0.5 flex-1 my-1 bg-slate-200" />
                </div>
                <div className="flex-1 pb-4">
                  <h4 className="font-extrabold text-sm text-slate-700">Doorstep Verification &amp; Handover</h4>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Courier executive will verify the product at doorstep. Share the 4-digit OTP: <strong className="font-mono text-[#9f0038]">{returnPickupOtp || 'Pending dispatch'}</strong>.
                  </p>
                </div>
              </div>

              {/* Return Step 4 */}
              <div className="flex gap-4 relative">
                <div className="flex flex-col items-center">
                  <div className="w-4 h-4 rounded-full border-2 border-slate-300 bg-white shrink-0 mt-0.5" />
                </div>
                <div className="flex-1 pb-2">
                  <h4 className="font-extrabold text-sm text-slate-700">100% Refund Credited</h4>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Amount ₹{price} will be credited to your Bank/UPI account instantly upon successful pickup scan.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <>
          {/* 1. Order Confirmed Milestone */}
          <div className="flex gap-4 relative">
            <div className="flex flex-col items-center">
              <div className="w-4 h-4 rounded-full bg-emerald-600 shrink-0 mt-0.5 shadow-sm" />
              <div
                className={`w-0.5 flex-1 my-1 ${
                  isCancelled
                    ? 'bg-slate-200'
                    : isShipped || isOutForDelivery || isDelivered
                    ? 'bg-emerald-600'
                    : 'bg-slate-200'
                }`}
              />
            </div>

            <div className="flex-1 pb-4">
              <div className="flex items-baseline gap-2 flex-wrap">
                <h4 className="font-extrabold text-sm text-slate-900">Order Confirmed</h4>
                <span className="text-slate-500 font-semibold">{track?.placedDateStr}</span>
              </div>

              <div className="mt-2.5 space-y-3 pl-1 text-slate-600 font-medium">
                <div>
                  <p className="text-slate-800 font-semibold">Your Order has been placed.</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">{track?.events?.placed}</p>
                </div>
                <div>
                  <p className="text-slate-800 font-semibold">
                    {isShipped || isOutForDelivery || isDelivered
                      ? 'Seller has processed your order.'
                      : 'Seller has received and is processing your order.'}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">{track?.events?.processed}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Cancelled Milestone Branch */}
          {isCancelled ? (
            <div className="flex gap-4 relative">
              <div className="flex flex-col items-center">
                <div className="w-4 h-4 rounded-full bg-red-600 shrink-0 mt-0.5 shadow-sm" />
              </div>
              <div className="flex-1 pb-4">
                <h4 className="font-extrabold text-sm text-red-600">Order Cancelled</h4>
                <p className="text-[11px] text-slate-500 mt-1">This order was cancelled by customer request.</p>
              </div>
            </div>
          ) : isShipped || isOutForDelivery || isDelivered ? (
            <div className="flex gap-4 relative">
              <div className="flex flex-col items-center">
                <div className="w-4 h-4 rounded-full bg-emerald-600 shrink-0 mt-0.5 shadow-sm" />
                <div
                  className={`w-0.5 flex-1 my-1 ${
                    isOutForDelivery || isDelivered ? 'bg-emerald-600' : 'bg-slate-200'
                  }`}
                />
              </div>

              <div className="flex-1 pb-4">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <h4 className="font-extrabold text-sm text-slate-900">Shipped</h4>
                  <span className="text-slate-500 font-semibold">{track?.shippedDateStr}</span>
                </div>

                {/* Only show Courier & AWB Card if real courier info exists */}
                {realCourier && realAwb && (
                  <div className="mt-2.5 bg-slate-50 border border-slate-200/90 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-1">
                      <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                        🚚 {realCourier}
                      </span>
                      {realTrackingUrl && (
                        <a
                          href={realTrackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-bold text-emerald-700 hover:text-emerald-900 flex items-center gap-1 bg-white border border-emerald-200 px-2 py-0.5 rounded-md shadow-xs"
                        >
                          Track on Portal ↗
                        </a>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-600 font-mono">
                      <span>AWB: <strong className="text-slate-900">{realAwb}</strong></span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(realAwb, 'AWB Copied to clipboard!')}
                        className="text-[10px] text-blue-600 font-sans font-semibold hover:underline cursor-pointer"
                      >
                        Copy AWB
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-2.5 pl-1 text-slate-600 font-medium text-xs">
                  <p className="text-slate-800 font-semibold">Your package has been dispatched by the seller.</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">In transit to destination city</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex gap-4 relative">
              <div className="flex flex-col items-center">
                <div className="w-4 h-4 rounded-full border-2 border-slate-300 bg-white shrink-0 mt-0.5" />
                <div className="w-0.5 flex-1 my-1 bg-slate-200" />
              </div>

              <div className="flex-1 pb-4">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <h4 className="font-extrabold text-sm text-slate-400">Shipped (Pending Dispatch)</h4>
                  <span className="text-slate-400 font-semibold text-xs">Expected within 24-48 hrs</span>
                </div>
                <div className="mt-2.5 space-y-2 pl-1 text-slate-500 font-medium">
                  <p className="text-slate-700 font-semibold">Package is being prepared by the seller.</p>
                  <p className="text-[11px] text-slate-400">
                    Courier partner will pick up package once packed.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* 3. Out For Delivery Milestone */}
          {!isCancelled && (
            <div className="flex gap-4 relative">
              <div className="flex flex-col items-center">
                <div
                  className={`w-4 h-4 rounded-full shrink-0 mt-0.5 ${
                    isDelivered ? 'bg-emerald-600' : 'border-2 border-slate-300 bg-white'
                  }`}
                />
                <div className={`w-0.5 flex-1 my-1 ${isDelivered ? 'bg-emerald-600' : 'bg-slate-200'}`} />
              </div>

              <div className="flex-1 pb-4">
                <h4 className={`font-extrabold text-sm ${isDelivered ? 'text-slate-900' : 'text-slate-500'}`}>
                  Out For Delivery
                </h4>
                <p className="text-[11px] text-slate-400 mt-1 pl-1 font-medium">
                  {isDelivered
                    ? 'Package was out for delivery with local hub driver.'
                    : 'Item yet to be delivered.'}
                </p>

                {isOutForDelivery && !isDelivered && (order.paymentMethod !== 'COD' || deliveryOtp) && (
                  <div className="mt-3 bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center justify-between">
                    <div>
                      <span className="text-[10px] font-black uppercase text-emerald-800 tracking-wider block">
                        Delivery OTP
                      </span>
                      {deliveryOtp ? (
                        <>
                          <span className="text-xl font-black font-mono text-emerald-950 tracking-widest">
                            {deliveryOtp}
                          </span>
                          <p className="text-[10px] text-emerald-700 mt-0.5">
                            📱 Sent to your phone via SMS. Share with delivery partner at doorstep.
                          </p>
                        </>
                      ) : (
                        <span className="inline-flex items-center mt-1 text-[11px] font-extrabold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md">
                          Pending dispatch
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. Delivery Milestone */}
          {!isCancelled && (
            <div className="flex gap-4 relative">
              <div className="flex flex-col items-center">
                <div
                  className={`w-4 h-4 rounded-full shrink-0 mt-0.5 ${
                    isDelivered ? 'bg-emerald-600' : 'border-2 border-slate-300 bg-white'
                  }`}
                />
              </div>

              <div className="flex-1">
                <h4 className={`font-extrabold text-sm ${isDelivered ? 'text-emerald-700' : 'text-slate-500'}`}>
                  {isDelivered ? 'Delivered' : 'Delivery Expected Soon'}
                </h4>
                <div className="mt-1 pl-1 text-[11px] text-slate-400 space-y-0.5 font-medium">
                  <p>{isDelivered ? 'Delivered to your doorstep.' : 'Item yet to be delivered.'}</p>
                </div>
              </div>
            </div>
          )}
          </>
          )}
        </div>

        {/* Bottom Sticky Action Footer */}
        {(isCancellable || isDelivered) && (
          <div className="p-4 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between gap-3 shrink-0">
            {isCancellable && (
              <button
                onClick={() => onCancelRequest(order)}
                className="w-full py-2.5 rounded-2xl border border-red-200 text-red-600 hover:bg-red-50 bg-white text-xs font-black transition-all text-center cursor-pointer shadow-sm active:scale-95"
              >
                Cancel Order
              </button>
            )}

            {isDelivered && (
              <button
                onClick={() => onDownloadInvoice && onDownloadInvoice(order)}
                className="w-full py-2.5 rounded-2xl border border-slate-300 text-slate-700 hover:bg-slate-100 bg-white text-xs font-bold transition-all text-center cursor-pointer shadow-sm active:scale-95 flex items-center justify-center gap-1.5"
              >
                <span>📄 Download Tax Invoice</span>
              </button>
            )}
          </div>
        )}

      </div>
    </div>
  );
}
