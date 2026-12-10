import axios from 'axios';
import { API_BASE } from '../config/apiConfig';
import { auth } from '../utils/firebase';

const LOGISTICS_BASE = `${API_BASE}/logistics`;

async function getAuthHeaders() {
  let token = null;
  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady().catch(() => {});
  }
  if (auth.currentUser) {
    token = await auth.currentUser.getIdToken().catch(() => null);
  }
  if (!token) {
    token = localStorage.getItem('adminToken') || localStorage.getItem('token');
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request(method, path, { data, params } = {}) {
  const headers = await getAuthHeaders();
  const res = await axios({
    method,
    url: `${LOGISTICS_BASE}${path}`,
    data,
    params,
    headers,
  });
  return res.data;
}

export const logisticsApi = {
  getDashboard: () => request('get', '/dashboard'),
  getPendingOrders: () => request('get', '/orders/pending-fulfillment'),

  // Shipments
  getShipments: (params) => request('get', '/shipments', { params }),
  getShipmentById: (id) => request('get', `/shipments/${id}`),
  createShipment: (payload) => request('post', '/shipments', { data: payload }),
  updateShipmentStatus: (id, payload) => request('patch', `/shipments/${id}/status`, { data: payload }),
  submitPod: (id, payload) => request('post', `/shipments/${id}/pod`, { data: payload }),

  // Labels & Documents
  generateLabel: (id) => request('post', `/shipments/${id}/label`),
  getShipmentDocuments: (id) => request('get', `/shipments/${id}/documents`),
  getAllDocuments: () => request('get', '/documents'),

  // Manifests & Pickups
  generateManifest: (payload) => request('post', '/manifests/generate', { data: payload }),
  getManifests: (params) => request('get', '/manifests', { params }),
  getPickups: () => request('get', '/pickups'),
  schedulePickup: (payload) => request('post', '/pickups', { data: payload }),
  updatePickupStatus: (id, payload) => request('patch', `/pickups/${id}/status`, { data: payload }),

  // Rate Engine & Pincodes
  calculateRates: (payload) => request('post', '/rates/calculate', { data: payload }),
  getPincodes: (search) => request('get', '/pincodes', { params: search ? { search } : {} }),
  checkPincode: (pincode) => request('get', `/pincodes/check/${pincode}`),

  // Warehouses & Partners
  getWarehouses: () => request('get', '/warehouses'),
  createWarehouse: (payload) => request('post', '/warehouses', { data: payload }),
  getPartners: () => request('get', '/partners'),
  togglePartnerStatus: (id, status) => request('patch', `/partners/${id}/status`, { data: { status } }),

  // NDR Desk
  getNdrQueue: () => request('get', '/ndr'),
  logNdrAttempt: (payload) => request('post', '/ndr/attempts', { data: payload }),
  resolveNdr: (payload) => request('post', '/ndr/resolve', { data: payload }),

  // Standalone Portal Auth & Dual Rider Onboarding
  portalLogin: (portalType) => request('post', '/portal/login', { data: { portalType } }),
  selfRegisterRider: (payload) => request('post', '/rider/auth/register', { data: payload }),

  // Hub Manager: Rider Fleet & Delivery Runsheets (DRS) + EOD Cash Settlement
  getRiders: (params) => request('get', '/riders', { params }),
  createRider: (payload) => request('post', '/riders', { data: payload }),
  reviewRiderKyc: (id, payload) => request('patch', `/riders/${id}/kyc`, { data: payload }),
  getRunsheets: (params) => request('get', '/runsheets', { params }),
  createRunsheet: (payload) => request('post', '/runsheets', { data: payload }),
  settleRunsheet: (id, payload) => request('post', `/runsheets/${id}/settle`, { data: payload }),

  // Courier Boy / Rider App Operations
  getMyRiderDashboard: () => request('get', '/rider/me'),
  toggleRiderShift: (payload) => request('patch', '/rider/shift', { data: payload }),
  deliverWithOtp: (shipmentId, payload) => request('post', `/rider/shipments/${shipmentId}/deliver`, { data: payload }),
  failDeliveryFromRider: (shipmentId, payload) => request('post', `/rider/shipments/${shipmentId}/ndr`, { data: payload }),
  initiateMaskedCall: (shipmentId) => request('post', `/rider/shipments/${shipmentId}/call`),
  submitReversePickupQc: (shipmentId, payload) =>
    request('post', `/rider/reverse-pickup/${shipmentId}/qc`, { data: payload }),

  // Reverse Logistics Dispatch & Hub Inbound QC
  assignReverseRunsheet: (payload) => request('post', '/returns/assign-runsheet', { data: payload }),
  completeInboundReturnQc: (shipmentId, payload) =>
    request('post', `/returns/${shipmentId}/inbound-qc`, { data: payload }),

  // Public Buyer Live Tracking (Unauthenticated)
  publicTrackByAwb: async (awb, phoneLast4) => {
    const res = await axios.get(`${LOGISTICS_BASE}/public/track/${encodeURIComponent(awb)}`, {
      params: phoneLast4 ? { phoneLast4 } : {},
    });
    return res.data;
  },
};
