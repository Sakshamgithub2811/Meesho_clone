import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Calculator, MapPin, Truck, Warehouse, Plus, CheckCircle2, XCircle } from 'lucide-react';
import { logisticsApi } from '../../../services/logisticsApiService';
import { toast } from 'sonner';

export default function RateCalculatorPincodeTab({ warehouses = [], partners = [], onRefresh }) {
  // Rate calculator state
  const [originPincode, setOriginPincode] = useState(warehouses[0]?.pincode || '110020');
  const [destPincode, setDestPincode] = useState('400001');
  const [weightKg, setWeightKg] = useState('0.8');
  const [paymentMethod, setPaymentMethod] = useState('COD');
  const [orderAmount, setOrderAmount] = useState('999');
  const [rateResult, setRateResult] = useState(null);
  const [rateLoading, setRateLoading] = useState(false);

  // PIN Serviceability state
  const [checkPin, setCheckPin] = useState('110001');
  const [pinResult, setPinResult] = useState(null);
  const [pinLoading, setPinLoading] = useState(false);

  // Add Warehouse modal toggle
  const [showAddWh, setShowAddWh] = useState(false);
  const [whForm, setWhForm] = useState({
    warehouseCode: '',
    name: '',
    type: 'REGIONAL_DEPOT',
    contactPerson: '',
    phone: '',
    addressLine1: '',
    city: '',
    state: '',
    pincode: '',
  });

  const handleCalculateRates = async (e) => {
    e.preventDefault();
    try {
      setRateLoading(true);
      const res = await logisticsApi.calculateRates({
        originPincode,
        destPincode,
        weightKg: Number(weightKg) || 0.5,
        paymentMethod,
        orderAmount: Number(orderAmount) || 0,
      });
      if (res.success) setRateResult(res.data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Rate calculation failed');
    } finally {
      setRateLoading(false);
    }
  };

  const handleCheckPincode = async (e) => {
    e.preventDefault();
    try {
      setPinLoading(true);
      const res = await logisticsApi.checkPincode(checkPin);
      if (res.success) setPinResult(res.data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Invalid PIN code');
    } finally {
      setPinLoading(false);
    }
  };

  const handleCreateWarehouse = async (e) => {
    e.preventDefault();
    try {
      const res = await logisticsApi.createWarehouse(whForm);
      if (res.success) {
        toast.success('Warehouse hub created!');
        setShowAddWh(false);
        setWhForm({
          warehouseCode: '',
          name: '',
          type: 'REGIONAL_DEPOT',
          contactPerson: '',
          phone: '',
          addressLine1: '',
          city: '',
          state: '',
          pincode: '',
        });
        onRefresh?.();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to add warehouse');
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Multi-Courier Zonal Rate Calculator */}
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <Calculator className="w-4 h-4 text-[#b7004d]" /> Multi-Courier Freight & Zonal Rate Calculator
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleCalculateRates} className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-bold text-gray-600">Origin PIN</label>
                <Input value={originPincode} onChange={(e) => setOriginPincode(e.target.value)} maxLength={6} className="h-9 mt-1 text-xs rounded-xl" />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Dest PIN</label>
                <Input value={destPincode} onChange={(e) => setDestPincode(e.target.value)} maxLength={6} className="h-9 mt-1 text-xs rounded-xl" />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Weight (kg)</label>
                <Input type="number" step="0.1" value={weightKg} onChange={(e) => setWeightKg(e.target.value)} className="h-9 mt-1 text-xs rounded-xl" />
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Payment Mode</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full h-9 mt-1 text-xs border border-gray-300 rounded-xl px-2.5 bg-white"
                >
                  <option value="COD">COD</option>
                  <option value="PREPAID">Prepaid</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-bold text-gray-600">Order Value (₹)</label>
                <Input type="number" value={orderAmount} onChange={(e) => setOrderAmount(e.target.value)} className="h-9 mt-1 text-xs rounded-xl" />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={rateLoading} className="w-full h-9 rounded-xl text-xs bg-[#b7004d] hover:bg-[#96003f] text-white">
                  {rateLoading ? 'Calculating...' : 'Compare Rates'}
                </Button>
              </div>
            </form>

            {rateResult && (
              <div className="space-y-2.5 pt-2 border-t border-gray-100">
                <div className="text-xs font-bold text-gray-700">
                  Route Classification: <span className="text-[#b7004d]">{rateResult.zoneLabel}</span>
                </div>
                <div className="space-y-2">
                  {(rateResult.allQuotes || []).map((q) => (
                    <div key={q.partnerId} className="p-3 rounded-xl bg-gray-50 border border-gray-200 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-bold text-gray-900 flex items-center gap-1.5">
                          {q.partnerName}
                          {rateResult.cheapest?.partnerId === q.partnerId && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px]">CHEAPEST</span>
                          )}
                          {rateResult.fastest?.partnerId === q.partnerId && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 text-[10px]">FASTEST</span>
                          )}
                        </div>
                        <div className="text-[11px] text-gray-500 mt-0.5">
                          Base ₹{q.breakdown.baseRate} + Extra ₹{q.breakdown.extraWeightCharge} + Fuel ₹{q.breakdown.fuelSurcharge} + COD ₹{q.breakdown.codCharge} + GST ₹{q.breakdown.gstAmount}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-black text-gray-900">₹{q.totalCost}</div>
                        <div className="text-[11px] text-gray-500">ETA {q.expectedSlaDays} day(s)</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Serviceable PIN Code Checker */}
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <MapPin className="w-4 h-4 text-indigo-600" /> PIN Code Serviceability & COD Check
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleCheckPincode} className="flex gap-2">
              <Input
                value={checkPin}
                onChange={(e) => setCheckPin(e.target.value)}
                maxLength={6}
                placeholder="Enter 6-digit Indian PIN code..."
                className="h-9 text-xs rounded-xl flex-1"
              />
              <Button type="submit" disabled={pinLoading} className="h-9 rounded-xl text-xs bg-indigo-600 hover:bg-indigo-700 text-white">
                {pinLoading ? 'Checking...' : 'Check Serviceability'}
              </Button>
            </form>

            {pinResult && (
              <div className="p-4 rounded-2xl bg-gray-50 border border-gray-200 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-sm text-gray-900">
                    PIN {pinResult.pincode} {pinResult.city ? `— ${pinResult.city}, ${pinResult.state}` : ''}
                  </span>
                  {pinResult.serviceable ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                      <CheckCircle2 className="w-4 h-4" /> Serviceable ({pinResult.inDirectory ? 'Verified Hub' : 'National Network'})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-rose-600 font-bold">
                      <XCircle className="w-4 h-4" /> Non-Serviceable
                    </span>
                  )}
                </div>
                <div className="flex gap-3 text-[11px] font-semibold">
                  <span>COD: {pinResult.codAvailable ? '✅ Yes' : '❌ No'}</span>
                  <span>Prepaid: {pinResult.prepaidAvailable ? '✅ Yes' : '❌ No'}</span>
                  <span>Reverse Pickup: {pinResult.reversePickupAvailable ? '✅ Yes' : '❌ No'}</span>
                  <span>Min SLA: {pinResult.minDeliverySlaDays} day(s)</span>
                </div>
                <div className="space-y-1.5 pt-2 border-t border-gray-200">
                  {(pinResult.partners || []).map((p) => (
                    <div key={p.partnerId} className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-gray-700">{p.partnerName} ({p.serviceType})</span>
                      <span className="text-gray-500">SLA {p.slaDays}d • COD {p.cod ? 'Yes' : 'No'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Warehouses & Courier Partners */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <Warehouse className="w-4 h-4 text-amber-600" /> Fulfillment Warehouses ({warehouses.length})
            </CardTitle>
            <Button type="button" size="sm" variant="outline" onClick={() => setShowAddWh((v) => !v)} className="h-7 rounded-lg text-[11px] gap-1">
              <Plus className="w-3.5 h-3.5" /> Add Hub
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {showAddWh && (
              <form onSubmit={handleCreateWarehouse} className="p-3 rounded-2xl bg-amber-50/50 border border-amber-200 grid grid-cols-2 gap-2">
                <Input required placeholder="Code (e.g. WH-JPR-01)" value={whForm.warehouseCode} onChange={(e) => setWhForm({ ...whForm, warehouseCode: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="Hub Name" value={whForm.name} onChange={(e) => setWhForm({ ...whForm, name: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="Phone" value={whForm.phone} onChange={(e) => setWhForm({ ...whForm, phone: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="Address Line 1" value={whForm.addressLine1} onChange={(e) => setWhForm({ ...whForm, addressLine1: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="City" value={whForm.city} onChange={(e) => setWhForm({ ...whForm, city: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="State" value={whForm.state} onChange={(e) => setWhForm({ ...whForm, state: e.target.value })} className="h-8 text-xs bg-white" />
                <Input required placeholder="6-digit Pincode" maxLength={6} value={whForm.pincode} onChange={(e) => setWhForm({ ...whForm, pincode: e.target.value })} className="h-8 text-xs bg-white" />
                <Button type="submit" size="sm" className="h-8 text-xs bg-[#b7004d] text-white">Save Hub</Button>
              </form>
            )}
            {warehouses.map((w) => (
              <div key={w.id} className="p-3 rounded-2xl border border-gray-100 bg-gray-50/70 flex items-center justify-between text-xs">
                <div>
                  <div className="font-bold text-gray-900">
                    {w.name} <span className="font-mono text-[11px] text-[#b7004d]">({w.warehouseCode})</span>
                  </div>
                  <div className="text-[11px] text-gray-500">
                    {w.addressLine1}, {w.city}, {w.state} - {w.pincode}
                  </div>
                </div>
                <div className="text-right">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px]">{w.type}</span>
                  <div className="text-[11px] text-gray-400 mt-1">{w._count?.shipments || 0} shipments</div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="border border-gray-100 shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-extrabold flex items-center gap-2">
              <Truck className="w-4 h-4 text-blue-600" /> Active Logistics Partners ({partners.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {partners.map((p) => (
              <div key={p.id} className="p-3 rounded-2xl border border-gray-100 bg-gray-50/70 flex items-center justify-between text-xs">
                <div>
                  <div className="font-bold text-gray-900">
                    {p.name} <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-200 text-gray-700 ml-1">{p.serviceType}</span>
                  </div>
                  <div className="text-[11px] text-gray-500 mt-0.5">
                    Rate Slabs: {p.rateCards?.length || 0} zones • COD: {p.supportsCod ? 'Yes' : 'No'} • Reverse: {p.supportsReverse ? 'Yes' : 'No'}
                  </div>
                </div>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${p.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-600'}`}>
                  {p.status}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
