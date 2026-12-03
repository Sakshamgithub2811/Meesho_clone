import React, { useState, useEffect, useMemo } from 'react';
import {
  Users,
  Shield,
  ShieldCheck,
  ShieldAlert,
  UserCheck,
  Truck,
  Package,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Lock,
  Eye,
  EyeOff,
  KeyRound,
  Building,
  Phone,
  Mail,
  RefreshCw,
  Sparkles,
  Info,
  Check,
  MapPin,
  ExternalLink,
  ChevronRight,
  UserPlus,
  Sliders,
  Save,
  Search,
  Filter,
  Layers,
  X,
  Store,
  Clock,
  History,
  Activity
} from 'lucide-react';
import { toast } from 'sonner';
import {
  SUPPLIER_ROLES,
  getStoredSupplierSubRole,
  setStoredSupplierSubRole,
  getStoredSupplierPermissions,
  setStoredSupplierPermissions,
  isTabAllowedForRole
} from '../../../pages/supplier/supplierNavConfig';
import supplierApiService from '../../../services/supplierApiService';

// Full 12 Granular Permissions Matrix matching Meesho standard modules
export const ALL_PERMISSIONS_LIST = [
  {
    id: 'overview',
    label: 'Dashboard Overview',
    category: 'Dashboard & Metrics',
    desc: 'Live incoming orders chime, key performance indicators & daily gross revenue',
    badge: 'Overview',
    icon: '📊'
  },
  {
    id: 'inventory',
    label: 'Products & Inventory',
    category: 'Catalog & Inventory',
    desc: 'Manage products, variant matrix (Size × Color × Stock), and bulk actions',
    badge: 'Catalog',
    icon: '📦'
  },
  {
    id: 'add-product',
    label: 'Add New Products',
    category: 'Catalog & Inventory',
    desc: 'Single product creation with dynamic specs & bulk CSV/Excel catalog upload',
    badge: 'Add Product',
    icon: '➕'
  },
  {
    id: 'orders',
    label: 'Orders & Dispatch',
    category: 'Orders & Fulfillment',
    desc: 'Incoming order pipeline, 4x6 thermal shipping labels & courier pickup manifest',
    badge: 'Orders',
    icon: '🛒'
  },
  {
    id: 'finance',
    label: 'Settlements & Payouts',
    category: 'Finance & Bank',
    desc: '0% commission ledger, TDS deduction, Escrow balance & 7-day payout withdrawals',
    badge: 'Finance',
    icon: '💳'
  },
  {
    id: 'dropship',
    label: 'Dropship Fulfillment',
    category: 'Orders & Fulfillment',
    desc: 'B2B orders, wholesale catalog sync & marketplace dropship dispatch',
    badge: 'Dropship',
    icon: '🚚'
  },
  {
    id: 'returns',
    label: 'Returns & RTO Hub',
    category: 'Orders & Fulfillment',
    desc: 'Doorstep parcel inspection, ₹0 penalty checks & Wrong Return SPF safety claims',
    badge: 'Returns',
    icon: '🔄'
  },
  {
    id: 'reviews',
    label: 'Ratings & Reviews',
    category: 'Customer Experience',
    desc: 'Customer ratings, verified reviews & unboxing photo feedback monitor',
    badge: 'Reviews',
    icon: '⭐'
  },
  {
    id: 'kyc',
    label: 'Supplier KYC Hub',
    category: 'Business Compliance',
    desc: 'GSTIN, PAN verification, Bank account penny-drop & Warehouse address docs',
    badge: 'KYC',
    icon: '🛡️'
  },
  {
    id: 'analytics',
    label: 'Sales Analytics',
    category: 'Dashboard & Metrics',
    desc: 'Comprehensive sales analytics, revenue trends & top-performing SKUs',
    badge: 'Analytics',
    icon: '📈'
  },
  {
    id: 'profile',
    label: 'Store Profile & Bank',
    category: 'Store Settings',
    desc: 'Edit legal business name, registered GSTIN, and beneficiary bank account',
    badge: 'Profile',
    icon: '🏪'
  },
  {
    id: 'staff',
    label: 'Team & RBAC Permissions',
    category: 'Store Settings',
    desc: 'Manage store staff accounts, customize roles & grant/revoke granular permissions',
    badge: 'RBAC',
    icon: '👥'
  }
];

export const ROLE_PRESET_MAP = {
  OWNER: {
    label: 'Store Owner (Admin)',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    permissions: [
      'overview', 'inventory', 'add-product', 'orders', 'finance',
      'dropship', 'returns', 'reviews', 'kyc', 'analytics', 'profile', 'staff'
    ]
  },
  DISPATCH_STAFF: {
    label: 'Warehouse & Dispatch Staff',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
    permissions: ['orders', 'dropship', 'returns', 'staff']
  },
  CATALOG_EXECUTIVE: {
    label: 'Catalog & Inventory Executive',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-300',
    permissions: ['inventory', 'add-product', 'reviews', 'staff']
  },
  FINANCE_ACCOUNTS: {
    label: 'Finance & Accounts Specialist',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
    permissions: ['overview', 'finance', 'analytics', 'staff']
  },
  CUSTOM: {
    label: 'Custom Granular Role',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    permissions: []
  }
};

export default function SellerStaffManagement({ currentSubRole: propRole, onRoleChange }) {
  const [activeRole, setActiveRole] = useState(() => propRole || getStoredSupplierSubRole());
  const [activeViewTab, setActiveViewTab] = useState('roster'); // Default to real supplier roster
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [staffList, setStaffList] = useState([]);
  const [currentSupplierId, setCurrentSupplierId] = useState('');
  const [loadError, setLoadError] = useState(null);
  const isOwner = activeRole === 'OWNER';

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [filterRole, setFilterRole] = useState('ALL');

  // Permission Configuration Modal
  const [selectedMember, setSelectedMember] = useState(null);
  const [modalRole, setModalRole] = useState('OWNER');
  const [modalPermissions, setModalPermissions] = useState([]);
  const [modalStation, setModalStation] = useState('');

  // Invite Staff Modal & Credentials Slip
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [showAddPassword, setShowAddPassword] = useState(false);
  const [newStaff, setNewStaff] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    role: 'DISPATCH_STAFF',
    station: 'Warehouse Dispatch Bay'
  });

  // Edit Staff Member Modal
  const [editingMember, setEditingMember] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', phone: '', station: '' });

  // Reset Staff Password Modal (Store Owner) & Change My Password Modal (Self)
  const [resetPwdMember, setResetPwdMember] = useState(null);
  const [resetPwdInput, setResetPwdInput] = useState('');
  const [resettingPwd, setResettingPwd] = useState(false);

  const [showChangeMyPwdModal, setShowChangeMyPwdModal] = useState(false);
  const [myPwdForm, setMyPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [changingMyPwd, setChangingMyPwd] = useState(false);

  // Staff Activity & Operational Audit Trail State
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  const loadAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const logs = await supplierApiService.fetchSupplierAuditTrail(50);
      setAuditLogs(Array.isArray(logs) ? logs : []);
    } catch (err) {
      console.warn('Failed to load audit logs:', err);
    } finally {
      setLoadingAudit(false);
    }
  };

  useEffect(() => {
    if (activeViewTab === 'audit') {
      loadAuditLogs();
    }
  }, [activeViewTab]);

  // Sync prop changes
  useEffect(() => {
    if (propRole && propRole !== activeRole) {
      setActiveRole(propRole);
    }
  }, [propRole]);

  // Load real suppliers and staff from backend database
  const loadStaffProfiles = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await supplierApiService.fetchSupplierStaffList();
      if (res && res.success && Array.isArray(res.staff)) {
        setStaffList(res.staff);
        setCurrentSupplierId(res.currentSupplierId || '');
        setLoadError(null);

        // If current supplier is among staff, sync their permissions to storage
        const currentProfile = res.staff.find((s) => s.id === res.currentSupplierId);
        if (currentProfile && Array.isArray(currentProfile.permissions)) {
          setStoredSupplierPermissions(currentProfile.permissions);
          setStoredSupplierSubRole(currentProfile.role || 'OWNER');
          setActiveRole(currentProfile.role || 'OWNER');
        }
      } else {
        setLoadError(res?.error || 'Failed to retrieve staff profiles');
      }
    } catch (err) {
      console.warn('Failed to load database staff list:', err.message);
      setLoadError(err.message || 'Unauthorized / Database Error');
      toast.error('Failed to load real supplier profiles from database: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStaffProfiles();
  }, []);

  // 1-Click Role Switch Simulator handler
  const handleSelectRole = (roleKey) => {
    if (!SUPPLIER_ROLES[roleKey]) return;
    setStoredSupplierSubRole(roleKey);
    setActiveRole(roleKey);

    const presetPerms = ROLE_PRESET_MAP[roleKey]?.permissions || ROLE_PRESET_MAP.OWNER.permissions;
    setStoredSupplierPermissions(presetPerms);

    if (onRoleChange) {
      onRoleChange(roleKey);
    }
    const roleCfg = SUPPLIER_ROLES[roleKey];
    toast.success(`Role Mode Switched: ${roleCfg.label}`, {
      description: roleCfg.description,
      duration: 3500
    });
  };

  // Open Permission Configuration Modal for a member
  const handleOpenPermissionsModal = (member) => {
    setSelectedMember(member);
    setModalRole(member.role || 'OWNER');
    setModalPermissions(Array.isArray(member.permissions) ? [...member.permissions] : []);
    setModalStation(member.station || 'Main Office & Hub');
  };

  // Toggle a single permission in the modal
  const handleTogglePermission = (permId) => {
    setModalPermissions((prev) => {
      const exists = prev.includes(permId);
      const next = exists ? prev.filter((p) => p !== permId) : [...prev, permId];
      // Automatically switch to CUSTOM role if permissions deviate from preset
      setModalRole('CUSTOM');
      return next;
    });
  };

  // Change preset in the modal
  const handleApplyPresetInModal = (roleKey) => {
    setModalRole(roleKey);
    if (roleKey === 'CUSTOM') return;
    const perms = ROLE_PRESET_MAP[roleKey]?.permissions || [];
    setModalPermissions([...perms]);
  };

  // Select / Deselect All
  const handleSelectAllPerms = () => {
    setModalRole('OWNER');
    setModalPermissions(ALL_PERMISSIONS_LIST.map((p) => p.id));
  };

  const handleDeselectAllPerms = () => {
    setModalRole('CUSTOM');
    setModalPermissions(['staff']); // Always keep staff access
  };

  // Save Permissions to Database
  const handleSavePermissions = async () => {
    if (!selectedMember) return;
    setSavingId(selectedMember.id);
    try {
      const payload = {
        supplierRole: modalRole,
        permissions: modalPermissions,
        station: modalStation
      };

      const res = await supplierApiService.updateSupplierStaffPermissions(selectedMember.id, payload);

      if (res && res.success) {
        toast.success(`Permissions saved to database for ${selectedMember.name}!`);

        // If editing currently logged in supplier, update active session state
        if (selectedMember.id === currentSupplierId || selectedMember.isCurrent) {
          setStoredSupplierPermissions(modalPermissions);
          setStoredSupplierSubRole(modalRole);
          setActiveRole(modalRole);
          if (onRoleChange) onRoleChange(modalRole);
        }

        // Refresh local list
        setStaffList((prev) =>
          prev.map((s) =>
            s.id === selectedMember.id
              ? {
                  ...s,
                  role: modalRole,
                  permissions: modalPermissions,
                  station: modalStation
                }
              : s
          )
        );

        setSelectedMember(null);
      } else {
        throw new Error(res?.error || 'Database update failed');
      }
    } catch (err) {
      console.error('Error saving permissions:', err);
      toast.error('Failed to save permissions: ' + err.message);
    } finally {
      setSavingId(null);
    }
  };

  // Create new staff member in database
  const handleAddStaff = async (e) => {
    e.preventDefault();
    if (!newStaff.name.trim() || (!newStaff.email.trim() && !newStaff.phone.trim())) {
      toast.error('Please enter Staff Name and Mobile number or Email');
      return;
    }

    try {
      const assignedPerms = ROLE_PRESET_MAP[newStaff.role]?.permissions || ROLE_PRESET_MAP.DISPATCH_STAFF.permissions;

      const payload = {
        name: newStaff.name.trim(),
        email: newStaff.email.trim(),
        phone: newStaff.phone.trim(),
        password: newStaff.password.trim() || undefined,
        role: newStaff.role,
        station: newStaff.station.trim() || 'Warehouse Dispatch Bay',
        permissions: assignedPerms
      };

      const res = await supplierApiService.createSupplierStaff(payload);

      if (res && res.success) {
        toast.success(`Staff member "${newStaff.name}" added to database!`);
        setShowInviteModal(false);

        // Store credentials to display copyable slip
        if (res.initialPassword) {
          setCreatedCredentials({
            name: res.staff?.name || newStaff.name.trim(),
            email: res.staff?.email || newStaff.email.trim(),
            phone: res.staff?.phone || newStaff.phone.trim(),
            password: res.initialPassword,
            role: ROLE_PRESET_MAP[newStaff.role]?.label || newStaff.role,
            station: res.staff?.station || newStaff.station.trim() || 'Warehouse Dispatch Bay',
            loginUrl: `${window.location.origin}/supplier/auth/login`
          });
        }

        setNewStaff({
          name: '',
          email: '',
          phone: '',
          password: '',
          role: 'DISPATCH_STAFF',
          station: 'Warehouse Dispatch Bay'
        });
        loadStaffProfiles();
      } else {
        throw new Error(res?.error || 'Failed to add staff');
      }
    } catch (err) {
      console.error('Add staff error:', err);
      toast.error(err.message || 'Failed to add staff member');
    }
  };

  // Toggle staff active/suspended status
  const handleToggleStatus = async (id, nextActive) => {
    try {
      const res = await supplierApiService.toggleSupplierStaffStatus(id, nextActive);
      if (res && res.success) {
        toast.success(res.message);
        setStaffList((prev) =>
          prev.map((s) => (s.id === id ? { ...s, status: nextActive ? 'ACTIVE' : 'INACTIVE' } : s))
        );
      } else {
        throw new Error(res?.error || 'Failed to update status');
      }
    } catch (err) {
      toast.error('Failed to update status: ' + err.message);
    }
  };

  // Open Edit Profile & Station Modal
  const handleOpenEditModal = (member) => {
    setEditingMember(member);
    setEditForm({
      name: member.name || '',
      phone: member.phone && member.phone !== 'N/A' ? member.phone : '',
      station: member.station || 'Warehouse Station 1'
    });
  };

  // Save Edit Profile & Station Changes
  const handleSaveEditProfile = async (e) => {
    e.preventDefault();
    if (!editingMember) return;
    try {
      const res = await supplierApiService.updateSupplierStaffProfile(editingMember.id, editForm);
      if (res && res.success) {
        toast.success('Staff details updated successfully!');
        setStaffList((prev) =>
          prev.map((s) =>
            s.id === editingMember.id
              ? {
                  ...s,
                  name: editForm.name.trim() || s.name,
                  phone: editForm.phone.trim() || s.phone,
                  station: editForm.station.trim() || s.station
                }
              : s
          )
        );
        setEditingMember(null);
      } else {
        throw new Error(res?.error || 'Update failed');
      }
    } catch (err) {
      toast.error(err.message || 'Failed to update staff member');
    }
  };

  // Handle Resetting Staff Member Password (Store Owner)
  const handleResetStaffPasswordSubmit = async (e) => {
    e.preventDefault();
    if (!resetPwdMember) return;
    if (resetPwdInput.trim() && resetPwdInput.trim().length < 6) {
      toast.error('Password must be at least 6 characters long');
      return;
    }

    setResettingPwd(true);
    try {
      const res = await supplierApiService.resetSupplierStaffPassword(resetPwdMember.id, resetPwdInput.trim());
      if (res && res.success) {
        toast.success(`Password reset for ${resetPwdMember.name}!`);
        setCreatedCredentials({
          name: res.name || resetPwdMember.name,
          email: res.email || resetPwdMember.email,
          phone: resetPwdMember.phone,
          password: res.newPassword,
          role: ROLE_PRESET_MAP[resetPwdMember.role]?.label || resetPwdMember.role,
          station: resetPwdMember.station || 'Warehouse Dispatch Bay',
          loginUrl: `${window.location.origin}/supplier/auth/login`
        });
        setResetPwdMember(null);
        setResetPwdInput('');
      } else {
        throw new Error(res?.error || 'Failed to reset password');
      }
    } catch (err) {
      toast.error('Failed to reset password: ' + err.message);
    } finally {
      setResettingPwd(false);
    }
  };

  // Handle Changing Own Login Password
  const handleChangeMyPasswordSubmit = async (e) => {
    e.preventDefault();
    if (!myPwdForm.newPassword || myPwdForm.newPassword.trim().length < 6) {
      toast.error('New password must be at least 6 characters long');
      return;
    }
    if (myPwdForm.newPassword !== myPwdForm.confirmPassword) {
      toast.error('New password and Confirm password do not match');
      return;
    }

    setChangingMyPwd(true);
    try {
      const res = await supplierApiService.changeMySupplierPassword(
        myPwdForm.currentPassword,
        myPwdForm.newPassword.trim()
      );
      if (res && res.success) {
        toast.success('🔐 Your login password has been updated successfully!');
        setShowChangeMyPwdModal(false);
        setMyPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      } else {
        throw new Error(res?.error || 'Failed to update password');
      }
    } catch (err) {
      toast.error(err.message || 'Failed to change password');
    } finally {
      setChangingMyPwd(false);
    }
  };

  // Delete / Deactivate staff member
  const handleDeleteStaff = async (id, name) => {
    if (id === currentSupplierId) {
      toast.error('Cannot remove your own primary Store Owner account');
      return;
    }
    if (!window.confirm(`Are you sure you want to remove staff member "${name}"?`)) return;

    try {
      const res = await supplierApiService.deleteSupplierStaff(id);
      if (res && res.success) {
        toast.success(`Staff member "${name}" removed`);
        setStaffList((prev) => prev.filter((s) => s.id !== id));
      } else {
        throw new Error(res?.error || 'Failed to delete');
      }
    } catch (err) {
      toast.error('Failed to delete staff member: ' + err.message);
    }
  };

  // Filtered staff list
  const filteredStaff = useMemo(() => {
    return staffList.filter((s) => {
      // Role filter
      if (filterRole !== 'ALL' && s.role !== filterRole) {
        return false;
      }
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const nameMatch = (s.name || '').toLowerCase().includes(q);
        const storeMatch = (s.storeName || '').toLowerCase().includes(q);
        const emailMatch = (s.email || '').toLowerCase().includes(q);
        const phoneMatch = (s.phone || '').toLowerCase().includes(q);
        const stationMatch = (s.station || '').toLowerCase().includes(q);
        return nameMatch || storeMatch || emailMatch || phoneMatch || stationMatch;
      }
      return true;
    });
  }, [staffList, filterRole, searchQuery]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* 1. HERO BANNER */}
      <div className="rounded-3xl bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-6 sm:p-8 shadow-xl border border-indigo-900/50 relative overflow-hidden">
        <div className="absolute right-0 top-0 bottom-0 w-1/3 bg-radial from-pink-500/10 via-transparent to-transparent pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md border border-white/15 text-pink-300 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4 text-pink-400" />
              <span>Real-Time Database RBAC Engine (PostgreSQL)</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
              Supplier Roles &amp; Permissions Hub
            </h1>
            <p className="text-slate-300 text-xs sm:text-sm leading-relaxed">
              Manage all registered supplier profiles and staff team members directly from PostgreSQL database. 
              Assign custom roles, grant or revoke granular module access, and protect sensitive financial payouts.
            </p>
          </div>

          {/* Active Preview Pill */}
          <div className="bg-white/10 backdrop-blur-md border border-white/20 rounded-2xl p-4 sm:p-5 flex flex-col gap-2 shrink-0 md:min-w-[280px]">
            <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Your Active Role:
            </span>
            <div className="flex items-center gap-2.5">
              <span className="text-xl">
                {activeRole === 'OWNER' ? '👑' : activeRole === 'DISPATCH_STAFF' ? '🚚' : activeRole === 'FINANCE_ACCOUNTS' ? '💳' : '📦'}
              </span>
              <div>
                <p className="font-extrabold text-white text-base leading-snug">
                  {SUPPLIER_ROLES[activeRole]?.label || activeRole}
                </p>
                <p className="text-[11px] text-pink-200">
                  {ROLE_PRESET_MAP[activeRole]?.permissions?.length || 12} of 12 Permissions Active
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* View Switcher Tabs */}
        <div className="flex flex-wrap items-center gap-2 mt-6 pt-5 border-t border-white/10 text-xs font-semibold">
          <button
            onClick={() => setActiveViewTab('roster')}
            className={`px-4 py-2 rounded-xl transition cursor-pointer flex items-center gap-2 ${
              activeViewTab === 'roster'
                ? 'bg-pink-600 text-white shadow-md font-bold'
                : 'bg-white/10 text-slate-200 hover:bg-white/15'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Supplier Profiles &amp; Permissions ({staffList.length})</span>
          </button>

          <button
            onClick={() => setActiveViewTab('simulator')}
            className={`px-4 py-2 rounded-xl transition cursor-pointer flex items-center gap-2 ${
              activeViewTab === 'simulator'
                ? 'bg-pink-600 text-white shadow-md font-bold'
                : 'bg-white/10 text-slate-200 hover:bg-white/15'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>1-Click Role Switcher</span>
          </button>

          <button
            onClick={() => setActiveViewTab('matrix')}
            className={`px-4 py-2 rounded-xl transition cursor-pointer flex items-center gap-2 ${
              activeViewTab === 'matrix'
                ? 'bg-pink-600 text-white shadow-md font-bold'
                : 'bg-white/10 text-slate-200 hover:bg-white/15'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>Permissions Matrix</span>
          </button>

          <button
            onClick={() => setActiveViewTab('comparison')}
            className={`px-4 py-2 rounded-xl transition cursor-pointer flex items-center gap-2 ${
              activeViewTab === 'comparison'
                ? 'bg-pink-600 text-white shadow-md font-bold'
                : 'bg-white/10 text-slate-200 hover:bg-white/15'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
            <span>Supplier vs Dropshipper vs Logistics</span>
          </button>

          <button
            onClick={() => setActiveViewTab('audit')}
            className={`px-4 py-2 rounded-xl transition cursor-pointer flex items-center gap-2 ${
              activeViewTab === 'audit'
                ? 'bg-pink-600 text-white shadow-md font-bold'
                : 'bg-white/10 text-slate-200 hover:bg-white/15'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Staff Activity &amp; Audit Trail 📜</span>
          </button>
        </div>
      </div>

      {/* 2. TAB 1: REAL SUPPLIER ROSTER & PERMISSIONS (DEFAULT) */}
      {activeViewTab === 'roster' && (
        <div className="space-y-5">
          {/* Controls Bar: Search, Role Filter, Refresh, Invite */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex flex-1 items-center gap-2.5 max-w-md">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search supplier, store name, phone or email..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <select
                value={filterRole}
                onChange={(e) => setFilterRole(e.target.value)}
                className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-pink-500 cursor-pointer shrink-0"
              >
                <option value="ALL">All Roles ({staffList.length})</option>
                <option value="OWNER">Store Owner (Admin)</option>
                <option value="DISPATCH_STAFF">Dispatch Staff</option>
                <option value="CATALOG_EXECUTIVE">Catalog Executive</option>
                <option value="FINANCE_ACCOUNTS">Finance Specialist</option>
                <option value="CUSTOM">Custom Roles</option>
              </select>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-auto flex-wrap">
              <button
                type="button"
                onClick={() => setShowChangeMyPwdModal(true)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                title="Update your own PostgreSQL login password"
              >
                <KeyRound className="w-3.5 h-3.5 text-pink-600" />
                <span>My Password</span>
              </button>

              <button
                type="button"
                onClick={loadStaffProfiles}
                disabled={loading}
                className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
                title="Refresh from Database"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>

              {isOwner ? (
                <button
                  type="button"
                  onClick={() => setShowInviteModal(true)}
                  className="px-4 py-2 rounded-xl bg-[#b7004d] hover:bg-[#92003d] text-white font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer shadow-xs"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Add Team Member</span>
                </button>
              ) : (
                <span className="px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-500 font-semibold text-xs flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  <span>Staff View (Read-Only)</span>
                </span>
              )}
            </div>
          </div>

          {/* Loading Indicator */}
          {loading && staffList.length === 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
              <RefreshCw className="w-8 h-8 text-pink-600 animate-spin mx-auto" />
              <p className="text-sm font-bold text-slate-700">Loading supplier profiles from database...</p>
              <p className="text-xs text-slate-400">Fetching live RBAC roles and permissions from PostgreSQL</p>
            </div>
          )}

          {/* Database Load Error State */}
          {!loading && loadError && (
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-8 text-center space-y-3">
              <ShieldAlert className="w-10 h-10 text-rose-500 mx-auto" />
              <h4 className="text-base font-bold text-rose-900">Unable to Load Team Profiles from Database</h4>
              <p className="text-xs text-rose-700 max-w-md mx-auto">
                {loadError}. Your authentication token may have expired or you are in read-only staff view.
              </p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={loadStaffProfiles}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-2 transition cursor-pointer shadow-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Database Sync</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectRole('OWNER')}
                  className="px-4 py-2 rounded-xl bg-white border border-rose-300 text-rose-700 font-bold text-xs hover:bg-rose-50 transition cursor-pointer"
                >
                  Switch to Store Owner Mode
                </button>
              </div>
            </div>
          )}

          {/* Empty State */}
          {!loading && !loadError && filteredStaff.length === 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
              <Users className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-base font-bold text-slate-700">No matching supplier profiles found</p>
              <p className="text-xs text-slate-500">
                {searchQuery ? `No results for "${searchQuery}". Try a different search.` : 'No suppliers registered in database yet.'}
              </p>
              <div className="flex items-center justify-center gap-3 pt-2">
                {searchQuery ? (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="text-xs font-bold text-pink-600 hover:underline cursor-pointer"
                  >
                    Clear Search Filter
                  </button>
                ) : (
                  <button
                    onClick={loadStaffProfiles}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 transition cursor-pointer flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh from Database</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Supplier Profile Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredStaff.map((member) => {
              const roleConfig = ROLE_PRESET_MAP[member.role] || ROLE_PRESET_MAP.OWNER;
              const permsCount = Array.isArray(member.permissions) ? member.permissions.length : 12;
              const isCurrentUser = member.isCurrent || member.id === currentSupplierId;

              return (
                <div
                  key={member.id}
                  className={`bg-white rounded-3xl border transition-all p-5 flex flex-col justify-between shadow-xs hover:shadow-md relative ${
                    isCurrentUser ? 'border-pink-300 ring-2 ring-pink-500/10' : 'border-slate-200'
                  }`}
                >
                  {/* Top Bar: Avatar, Names, Role Badge */}
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-pink-100 to-indigo-100 border border-pink-200 flex items-center justify-center font-black text-slate-800 text-sm shrink-0 shadow-2xs">
                          {member.name.charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h4 className="font-extrabold text-slate-900 text-sm truncate">
                              {member.name}
                            </h4>
                            {isCurrentUser && (
                              <span className="text-[10px] font-black text-pink-700 bg-pink-50 border border-pink-200 px-1.5 py-0.2 rounded-md">
                                You ({member.role === 'OWNER' ? 'Owner' : 'Staff'})
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 font-medium truncate flex items-center gap-1 mt-0.5">
                            <Store className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="truncate">{member.storeName || 'Verified Store'}</span>
                          </p>
                        </div>
                      </div>

                      {!isCurrentUser && (
                        <button
                          type="button"
                          onClick={() => handleDeleteStaff(member.id, member.name)}
                          className="text-slate-300 hover:text-rose-600 transition p-1 cursor-pointer shrink-0"
                          title="Remove from store"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {/* Role & Station Pill */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className={`inline-flex items-center gap-1 text-[11px] font-black uppercase px-2.5 py-0.5 rounded-full border ${roleConfig.badgeClass}`}>
                        <span>{member.role === 'OWNER' ? '👑' : member.role === 'DISPATCH_STAFF' ? '🚚' : '📦'}</span>
                        <span>{roleConfig.label}</span>
                      </span>

                      <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1 truncate max-w-[150px]">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="truncate">{member.station}</span>
                      </span>
                    </div>

                    {/* Contact & Meta Details */}
                    <div className="space-y-1.5 py-2.5 px-3 rounded-2xl bg-slate-50/80 border border-slate-100 text-xs text-slate-600">
                      <div className="flex items-center gap-2 truncate">
                        <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate font-medium">{member.email}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="font-medium">{member.phone}</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-200/50">
                        <span>Tier: <strong className="text-slate-700">{member.tier || 'Silver'}</strong></span>
                        <span>Added: <strong className="text-slate-700">{member.dateAdded || 'Active'}</strong></span>
                      </div>
                    </div>

                    {/* Active Permissions Summary Pills */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                          Active Entitlements:
                        </span>
                        <span className="text-xs font-black text-pink-700">
                          {permsCount} / 12 Modules
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {(member.permissions || []).slice(0, 5).map((permId) => {
                          const meta = ALL_PERMISSIONS_LIST.find((p) => p.id === permId);
                          return (
                            <span
                              key={permId}
                              className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200"
                            >
                              {meta?.badge || permId}
                            </span>
                          );
                        })}
                        {(member.permissions?.length || 0) > 5 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-pink-50 text-pink-700 border border-pink-200">
                            +{member.permissions.length - 5} more
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons: Status Toggle, Edit, Configure Permissions */}
                  <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      {isOwner && !isCurrentUser ? (
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(member.id, member.status !== 'ACTIVE')}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer ${
                            member.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                              : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                          }`}
                          title={member.status === 'ACTIVE' ? 'Click to Suspend staff access' : 'Click to Activate staff access'}
                        >
                          <span className={`w-2 h-2 rounded-full ${member.status === 'ACTIVE' ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
                          <span>{member.status === 'ACTIVE' ? 'Active' : 'Suspended'}</span>
                        </button>
                      ) : (
                        <span className={`text-[11px] font-bold flex items-center gap-1 ${member.status === 'ACTIVE' ? 'text-emerald-600' : 'text-rose-600'}`}>
                          <span className={`w-2 h-2 rounded-full ${member.status === 'ACTIVE' ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
                          {member.status}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {isOwner && !isCurrentUser && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setResetPwdMember(member);
                              setResetPwdInput('');
                            }}
                            className="px-2.5 py-1.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold text-xs flex items-center gap-1 transition cursor-pointer shadow-2xs"
                            title="Reset Staff Login Password"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>Reset Pwd</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(member)}
                            className="px-2.5 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1 transition cursor-pointer shadow-2xs"
                            title="Edit Station & Name"
                          >
                            <span>Edit</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenPermissionsModal(member)}
                        className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center gap-1.5 transition cursor-pointer shadow-xs active:scale-95"
                      >
                        <Sliders className="w-3.5 h-3.5 text-pink-400" />
                        <span>{isOwner ? 'Permissions' : 'View Permissions'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. TAB 2: LIVE ROLE SWITCHER (SIMULATOR) */}
      {activeViewTab === 'simulator' && (
        <div className="space-y-6">
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 flex items-start gap-3.5">
            <Info className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm text-amber-900 leading-relaxed">
              <strong className="font-bold">Live Role Preview Engine:</strong> Select any of the standard roles below to test how the supplier console adapts in real-time. Notice how sidebar menu tabs, financial balances, and catalog controls instantly lock or unlock based on assigned privileges.
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {/* Owner */}
            <div
              onClick={() => handleSelectRole('OWNER')}
              className={`rounded-3xl p-6 transition-all cursor-pointer border-2 relative flex flex-col justify-between ${
                activeRole === 'OWNER'
                  ? 'bg-white border-emerald-500 shadow-xl ring-4 ring-emerald-500/10'
                  : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
              }`}
            >
              {activeRole === 'OWNER' && (
                <div className="absolute top-4 right-4 bg-emerald-500 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full flex items-center gap-1 shadow-xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                  <span>Active View</span>
                </div>
              )}
              <div className="space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-emerald-100 border border-emerald-200 flex items-center justify-center text-2xl shadow-xs">
                  👑
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">Store Owner (Admin)</h3>
                  <p className="text-xs text-slate-500 mt-1">Complete Store Authority</p>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Full control over Bank Account KYC, Financial Settlements, 0% Commission calculations, 
                  Staff invitations, and all product/orders operations.
                </p>
                <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-700">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Bank KYC &amp; Penny Drop Access</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Financial Payouts &amp; 7-Day Transfers</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Staff &amp; Role Access Control</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Orders, Shipping Labels &amp; Pickup Manifest</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                className={`mt-6 w-full py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
                  activeRole === 'OWNER'
                    ? 'bg-emerald-600 text-white shadow-md'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {activeRole === 'OWNER' ? 'Currently Active' : 'Switch to Store Owner'}
              </button>
            </div>

            {/* Dispatch Staff */}
            <div
              onClick={() => handleSelectRole('DISPATCH_STAFF')}
              className={`rounded-3xl p-6 transition-all cursor-pointer border-2 relative flex flex-col justify-between ${
                activeRole === 'DISPATCH_STAFF'
                  ? 'bg-white border-blue-500 shadow-xl ring-4 ring-blue-500/10'
                  : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
              }`}
            >
              {activeRole === 'DISPATCH_STAFF' && (
                <div className="absolute top-4 right-4 bg-blue-500 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full flex items-center gap-1 shadow-xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                  <span>Active View</span>
                </div>
              )}
              <div className="space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-blue-100 border border-blue-200 flex items-center justify-center text-2xl shadow-xs">
                  🚚
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">Warehouse / Dispatch Staff</h3>
                  <p className="text-xs text-slate-500 mt-1">Order Fulfilment &amp; Handover Only</p>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Operate packing slips, batch 4x6 thermal barcode printouts, courier manifest handover, 
                  and RTO return parcel verification. Sensitive financial tabs are hidden.
                </p>
                <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-700">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>Orders &amp; Live Melodic Chime</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>4x6 Thermal Shipping Labels</span>
                  </div>
                  <div className="flex items-center gap-2 text-rose-600 font-semibold">
                    <Lock className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>Financial Payouts &amp; Bank KYC Blocked</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                className={`mt-6 w-full py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
                  activeRole === 'DISPATCH_STAFF'
                    ? 'bg-blue-600 text-white shadow-md'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {activeRole === 'DISPATCH_STAFF' ? 'Currently Active' : 'Switch to Dispatch Staff'}
              </button>
            </div>

            {/* Catalog Executive */}
            <div
              onClick={() => handleSelectRole('CATALOG_EXECUTIVE')}
              className={`rounded-3xl p-6 transition-all cursor-pointer border-2 relative flex flex-col justify-between ${
                activeRole === 'CATALOG_EXECUTIVE'
                  ? 'bg-white border-purple-500 shadow-xl ring-4 ring-purple-500/10'
                  : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
              }`}
            >
              {activeRole === 'CATALOG_EXECUTIVE' && (
                <div className="absolute top-4 right-4 bg-purple-500 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full flex items-center gap-1 shadow-xs">
                  <Check className="w-3 h-3 stroke-[3]" />
                  <span>Active View</span>
                </div>
              )}
              <div className="space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-purple-100 border border-purple-200 flex items-center justify-center text-2xl shadow-xs">
                  📦
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">Catalog Executive</h3>
                  <p className="text-xs text-slate-500 mt-1">Products &amp; Stock Matrix</p>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Dedicated to product listings, dynamic specification toggles, multi-variant stock matrices, 
                  and customer review management. Orders &amp; financial payouts are hidden.
                </p>
                <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-700">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-purple-600 shrink-0" />
                    <span>Single &amp; Bulk CSV Product Upload</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-purple-600 shrink-0" />
                    <span>Variant Matrix (Size × Color × Stock)</span>
                  </div>
                  <div className="flex items-center gap-2 text-rose-600 font-semibold">
                    <Lock className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>Orders &amp; Financial Payouts Blocked</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                className={`mt-6 w-full py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
                  activeRole === 'CATALOG_EXECUTIVE'
                    ? 'bg-purple-600 text-white shadow-md'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {activeRole === 'CATALOG_EXECUTIVE' ? 'Currently Active' : 'Switch to Catalog Exec'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. TAB 3: PERMISSIONS MATRIX (SIDE-BY-SIDE) */}
      {activeViewTab === 'matrix' && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-5 sm:p-6 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base sm:text-lg font-black text-slate-900">
                Meesho Role &amp; Permission Entitlement Matrix
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Side-by-side comparison of all 12 operational modules across supplier staff roles.
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="flex items-center gap-1.5 text-emerald-700 font-semibold bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Full Access
              </span>
              <span className="flex items-center gap-1.5 text-rose-700 font-semibold bg-rose-50 px-2.5 py-1 rounded-lg border border-rose-200">
                <Lock className="w-3.5 h-3.5 text-rose-500" /> Restricted &amp; Hidden
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100/75 border-b border-slate-200 text-slate-700 font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3.5 px-4 sm:px-6 w-2/5">Module / Feature</th>
                  <th className="py-3.5 px-3 sm:px-4 text-center">👑 Owner (Admin)</th>
                  <th className="py-3.5 px-3 sm:px-4 text-center">🚚 Dispatch Staff</th>
                  <th className="py-3.5 px-3 sm:px-4 text-center">📦 Catalog Exec</th>
                  <th className="py-3.5 px-3 sm:px-4 text-center">💳 Finance Specialist</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ALL_PERMISSIONS_LIST.map((perm) => {
                  const ownerHas = ROLE_PRESET_MAP.OWNER.permissions.includes(perm.id);
                  const dispatchHas = ROLE_PRESET_MAP.DISPATCH_STAFF.permissions.includes(perm.id);
                  const catalogHas = ROLE_PRESET_MAP.CATALOG_EXECUTIVE.permissions.includes(perm.id);
                  const financeHas = ROLE_PRESET_MAP.FINANCE_ACCOUNTS.permissions.includes(perm.id);

                  return (
                    <tr key={perm.id} className="hover:bg-slate-50/50 transition">
                      <td className="py-3.5 px-4 sm:px-6">
                        <div className="flex items-center gap-2.5">
                          <span className="text-base">{perm.icon}</span>
                          <div>
                            <p className="font-bold text-slate-900 text-xs">{perm.label}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">{perm.desc}</p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 sm:px-4 text-center">
                        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full ${ownerHas ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400'}`}>
                          {ownerHas ? <CheckCircle2 className="w-4 h-4" /> : <Lock className="w-3.5 h-3.5" />}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 sm:px-4 text-center">
                        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full ${dispatchHas ? 'bg-blue-100 text-blue-700' : 'bg-rose-50 text-rose-400'}`}>
                          {dispatchHas ? <CheckCircle2 className="w-4 h-4" /> : <Lock className="w-3.5 h-3.5" />}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 sm:px-4 text-center">
                        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full ${catalogHas ? 'bg-purple-100 text-purple-700' : 'bg-rose-50 text-rose-400'}`}>
                          {catalogHas ? <CheckCircle2 className="w-4 h-4" /> : <Lock className="w-3.5 h-3.5" />}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 sm:px-4 text-center">
                        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full ${financeHas ? 'bg-amber-100 text-amber-700' : 'bg-rose-50 text-rose-400'}`}>
                          {financeHas ? <CheckCircle2 className="w-4 h-4" /> : <Lock className="w-3.5 h-3.5" />}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. TAB 4: MEESHO ECOSYSTEM COMPARISON */}
      {activeViewTab === 'comparison' && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-6">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-lg font-black text-slate-900">
              📌 Meesho Multi-Portal Ecosystem: Supplier vs Dropshipper vs Logistics Farq
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Meesho ke 3 distinct portals ka operational and revenue model comparison.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200 font-bold uppercase tracking-wider text-slate-700 text-[11px]">
                  <th className="py-3 px-4">Feature / Aspect</th>
                  <th className="py-3 px-4 bg-pink-50/70 text-[#b7004d]">Supplier Portal (supplier.)</th>
                  <th className="py-3 px-4 bg-purple-50/70 text-purple-900">Dropshipper Portal (dropshipper.)</th>
                  <th className="py-3 px-4 bg-blue-50/70 text-blue-900">Logistics Portal (logistics.)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr className="hover:bg-slate-50">
                  <td className="py-3.5 px-4 font-bold text-slate-800">Target User</td>
                  <td className="py-3.5 px-4 font-semibold text-pink-700">Manufacturer / Wholesaler (Warehouse)</td>
                  <td className="py-3.5 px-4 font-semibold text-purple-700">Reseller / Influencer (No Stock)</td>
                  <td className="py-3.5 px-4 font-semibold text-blue-700">Delivery Driver / Courier Hub Rider</td>
                </tr>
                <tr className="hover:bg-slate-50">
                  <td className="py-3.5 px-4 font-bold text-slate-800">Main Action</td>
                  <td className="py-3.5 px-4 text-slate-700">Product manufacture, pack &amp; dispatch with shipping label</td>
                  <td className="py-3.5 px-4 text-slate-700">Margin add karke product promote &amp; share karna</td>
                  <td className="py-3.5 px-4 text-slate-700">Parcel pick, barcode scan, transit &amp; doorstep delivery</td>
                </tr>
                <tr className="hover:bg-slate-50">
                  <td className="py-3.5 px-4 font-bold text-slate-800">Kamayi (Earnings)</td>
                  <td className="py-3.5 px-4 font-semibold text-slate-900">Wholesale Product Price (0% Commission)</td>
                  <td className="py-3.5 px-4 font-semibold text-slate-900">Reseller Margin (Selling Price - Wholesale)</td>
                  <td className="py-3.5 px-4 font-semibold text-slate-900">Per Delivery Fee / Shipping Commission</td>
                </tr>
                <tr className="hover:bg-slate-50">
                  <td className="py-3.5 px-4 font-bold text-slate-800">Physical Stock</td>
                  <td className="py-3.5 px-4 text-emerald-700 font-bold">✅ Khud ka physical warehouse stock</td>
                  <td className="py-3.5 px-4 text-rose-600 font-bold">❌ Zero physical stock (Supplier bhejta hai)</td>
                  <td className="py-3.5 px-4 text-blue-700 font-bold">📦 Sirf in-transit sealed packet</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =========================================================================
          5. TAB 4: STAFF ACTIVITY & OPERATIONAL AUDIT TRAIL (DATABASE BACKED)
      ========================================================================= */}
      {activeViewTab === 'audit' && (
        <div className="space-y-6">
          {/* Header & Controls */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-xl bg-pink-100 text-[#b7004d] flex items-center justify-center font-bold text-sm">
                    📜
                  </span>
                  <h3 className="text-lg font-black text-slate-900">
                    Store Staff Activity &amp; Audit Trail
                  </h3>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Immutable audit records from PostgreSQL database (<code>store_audit_logs</code>). Track which staff member dispatched orders, adjusted inventory stock, or requested payouts.
                </p>
              </div>

              <div className="flex items-center gap-2 self-end sm:self-auto">
                <button
                  type="button"
                  onClick={loadAuditLogs}
                  disabled={loadingAudit}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-2 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  <span>Refresh Feed</span>
                </button>
              </div>
            </div>

            {/* Quick Stat Counter Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Total Recorded Logs</p>
                <p className="text-xl font-black text-slate-900 mt-0.5">{auditLogs.length}</p>
              </div>
              <div className="p-3.5 rounded-2xl bg-blue-50/70 border border-blue-200/80">
                <p className="text-[11px] font-bold text-blue-700 uppercase tracking-wider">Order Dispatches</p>
                <p className="text-xl font-black text-blue-900 mt-0.5">
                  {auditLogs.filter((l) => l.resourceType === 'ORDER').length}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-purple-50/70 border border-purple-200/80">
                <p className="text-[11px] font-bold text-purple-700 uppercase tracking-wider">Stock Adjustments</p>
                <p className="text-xl font-black text-purple-900 mt-0.5">
                  {auditLogs.filter((l) => l.resourceType === 'PRODUCT').length}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                <p className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">Finance &amp; Payouts</p>
                <p className="text-xl font-black text-emerald-900 mt-0.5">
                  {auditLogs.filter((l) => l.resourceType === 'FINANCE').length}
                </p>
              </div>
            </div>
          </div>

          {/* Audit Logs List */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Activity className="w-4 h-4 text-pink-600" />
              <span>Real-Time Store Activity Stream</span>
            </h4>

            {loadingAudit ? (
              <div className="py-12 text-center space-y-3">
                <RefreshCw className="w-8 h-8 text-pink-600 animate-spin mx-auto" />
                <p className="text-xs font-bold text-slate-600">Loading audit trail from database...</p>
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="py-12 text-center space-y-3 border border-dashed border-slate-200 rounded-2xl p-8">
                <History className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-700">No staff activities recorded yet</p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  When warehouse staff dispatches an order, adjusts stock in the inventory table, or the store owner requests a settlement payout, actions will appear here automatically with full timestamps and staff attribution.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {auditLogs.map((log) => {
                  const roleConfig = ROLE_PRESET_MAP[log.staffRole] || ROLE_PRESET_MAP.OWNER;
                  const isOrder = log.resourceType === 'ORDER';
                  const isProduct = log.resourceType === 'PRODUCT';
                  const isFinance = log.resourceType === 'FINANCE';

                  const badgeColor = isOrder
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : isProduct
                    ? 'bg-purple-50 text-purple-800 border-purple-200'
                    : isFinance
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-slate-100 text-slate-800 border-slate-200';

                  const parsedMeta = typeof log.metadata === 'string' ? JSON.parse(log.metadata || '{}') : log.metadata || {};

                  return (
                    <div key={log.id} className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 hover:bg-slate-50/50 rounded-xl px-2 transition">
                      <div className="flex items-start gap-3">
                        {/* Avatar */}
                        <div className="w-9 h-9 rounded-xl bg-slate-900 text-white font-black text-xs flex items-center justify-center shrink-0 shadow-xs">
                          {(log.staffName || 'S').charAt(0).toUpperCase()}
                        </div>

                        {/* Details */}
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-xs text-slate-900">{log.staffName || 'Staff Member'}</span>
                            <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${roleConfig.badgeClass}`}>
                              {roleConfig.label}
                            </span>
                            <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md border ${badgeColor}`}>
                              {log.action}
                            </span>
                          </div>

                          <p className="text-xs text-slate-700 font-medium">
                            {log.description}
                          </p>

                          {/* Metadata Badges */}
                          {Object.keys(parsedMeta).length > 0 && (
                            <div className="flex items-center gap-2 flex-wrap pt-1 text-[11px]">
                              {parsedMeta.delta !== undefined && (
                                <span className={`font-mono font-bold px-2 py-0.5 rounded-md ${parsedMeta.delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                  {parsedMeta.delta > 0 ? `+${parsedMeta.delta}` : parsedMeta.delta} units (Now: {parsedMeta.newStock})
                                </span>
                              )}
                              {parsedMeta.awb && (
                                <span className="font-mono bg-blue-50 text-blue-700 px-2 py-0.5 rounded-md border border-blue-200">
                                  AWB: {parsedMeta.awb} ({parsedMeta.courier})
                                </span>
                              )}
                              {parsedMeta.utr && (
                                <span className="font-mono bg-emerald-50 text-emerald-800 px-2 py-0.5 rounded-md border border-emerald-200">
                                  UTR: {parsedMeta.utr}
                                </span>
                              )}
                              {parsedMeta.amount && (
                                <span className="font-semibold text-slate-600">
                                  Amount: ₹{Number(parsedMeta.amount).toLocaleString('en-IN')}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Timestamp */}
                      <div className="text-right shrink-0 sm:self-start">
                        <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-1 sm:justify-end">
                          <Clock className="w-3 h-3" />
                          {log.createdAt ? new Date(log.createdAt).toLocaleString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit'
                          }) : 'Just now'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          6. MODAL: CONFIGURE PERMISSIONS (INTERACTIVE GRANULAR RBAC EDITOR)
      ========================================================================= */}
      {selectedMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 sm:p-6 bg-gradient-to-r from-slate-900 to-indigo-950 text-white flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-xl bg-pink-500/20 text-pink-400 border border-pink-500/30 flex items-center justify-center font-bold text-sm">
                    ⚙️
                  </span>
                  <h3 className="text-lg font-black tracking-tight">Configure Supplier Permissions</h3>
                </div>
                <p className="text-xs text-slate-300">
                  Managing access for <strong className="text-white font-bold">{selectedMember.name}</strong> ({selectedMember.storeName})
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedMember(null)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body: Scrollable */}
            <div className="p-5 sm:p-6 overflow-y-auto space-y-6 text-xs">
              {!isOwner && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs flex items-center gap-2.5">
                  <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span className="font-medium">
                    <strong>Staff View Mode (Read-Only):</strong> Only the primary Store Owner (Admin) can modify roles, permissions, or workstation allocations.
                  </span>
                </div>
              )}

              {/* Preset Quick Select */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="font-extrabold text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-pink-600" />
                    <span>Quick Role Preset:</span>
                  </label>
                  {isOwner && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSelectAllPerms}
                        className="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer"
                      >
                        Check All (12)
                      </button>
                      <span className="text-slate-300">•</span>
                      <button
                        type="button"
                        onClick={handleDeselectAllPerms}
                        className="text-[11px] font-bold text-rose-600 hover:underline cursor-pointer"
                      >
                        Deselect All
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {Object.entries(ROLE_PRESET_MAP).map(([key, cfg]) => {
                    const isSelected = modalRole === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleApplyPresetInModal(key)}
                        className={`p-2.5 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between gap-1 ${
                          isSelected
                            ? 'bg-pink-50/70 border-pink-500 text-pink-900 font-bold shadow-xs'
                            : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 font-medium'
                        }`}
                      >
                        <span className="text-xs truncate">{cfg.label}</span>
                        <span className="text-[10px] text-slate-500">
                          {key === 'OWNER' ? 'Full Access' : key === 'CUSTOM' ? 'Customized' : `${cfg.permissions.length} Modules`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Station / Hub Assignment */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 text-xs flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  <span>Assigned Workstation / Hub Location:</span>
                </label>
                <input
                  type="text"
                  value={modalStation}
                  onChange={(e) => setModalStation(e.target.value)}
                  disabled={!isOwner}
                  placeholder="e.g. Surat Main Office & Dispatch Bay 2"
                  className={`w-full px-3.5 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium ${
                    !isOwner ? 'bg-slate-100 cursor-not-allowed text-slate-500' : ''
                  }`}
                />
              </div>

              {/* Granular Module Checkbox Grid */}
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <label className="font-extrabold text-slate-900 text-xs uppercase tracking-wider flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-slate-500" />
                    <span>Granular Module Entitlements ({modalPermissions.length} / 12 Granted):</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {ALL_PERMISSIONS_LIST.map((perm) => {
                    const isGranted = modalPermissions.includes(perm.id);

                    return (
                      <div
                        key={perm.id}
                        onClick={() => isOwner && handleTogglePermission(perm.id)}
                        className={`p-3 rounded-2xl border transition-all flex items-start gap-3 select-none ${
                          isOwner ? 'cursor-pointer' : 'cursor-default'
                        } ${
                          isGranted
                            ? 'bg-pink-50/50 border-pink-300 shadow-2xs'
                            : 'bg-white border-slate-200/80 hover:border-slate-300 opacity-75'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isGranted}
                          disabled={!isOwner}
                          onChange={() => isOwner && handleTogglePermission(perm.id)}
                          className="mt-0.5 w-4 h-4 rounded text-pink-600 focus:ring-pink-500 accent-pink-600 cursor-pointer disabled:cursor-default"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span>{perm.icon}</span>
                            <span className={`text-xs font-bold ${isGranted ? 'text-slate-900' : 'text-slate-600'}`}>
                              {perm.label}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-snug line-clamp-2">
                            {perm.desc}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setSelectedMember(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 font-bold text-xs cursor-pointer transition"
              >
                {isOwner ? 'Cancel' : 'Close'}
              </button>

              {isOwner && (
                <button
                  type="button"
                  onClick={handleSavePermissions}
                  disabled={savingId === selectedMember.id}
                  className="px-5 py-2.5 rounded-xl bg-[#b7004d] hover:bg-[#92003d] text-white font-bold text-xs flex items-center gap-2 cursor-pointer shadow-md transition disabled:opacity-50"
                >
                  {savingId === selectedMember.id ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving to Database...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Permissions</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          7. MODAL: INVITE NEW STAFF / SUB-SUPPLIER MEMBER
      ========================================================================= */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-pink-100 text-[#b7004d] flex items-center justify-center font-bold">
                  <UserPlus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">Add Store Team Member</h3>
                  <p className="text-[11px] text-slate-500">Creates an authorized user in database</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddStaff} className="space-y-4 text-xs">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ramesh Kumar"
                  value={newStaff.name}
                  onChange={(e) => setNewStaff({ ...newStaff, name: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Mobile Number (For OTP / Login) *
                </label>
                <input
                  type="tel"
                  required
                  placeholder="e.g. 9876543210"
                  value={newStaff.phone}
                  onChange={(e) => setNewStaff({ ...newStaff, phone: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  placeholder="e.g. ramesh.dispatch@store.in"
                  value={newStaff.email}
                  onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Initial Role Preset
                </label>
                <select
                  value={newStaff.role}
                  onChange={(e) => setNewStaff({ ...newStaff, role: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-semibold bg-white cursor-pointer"
                >
                  <option value="DISPATCH_STAFF">🚚 Warehouse &amp; Dispatch Staff (Orders Only)</option>
                  <option value="CATALOG_EXECUTIVE">📦 Catalog &amp; Inventory Executive (Products Only)</option>
                  <option value="FINANCE_ACCOUNTS">💳 Finance &amp; Accounts (Settlements Only)</option>
                  <option value="OWNER">👑 Store Owner / Co-Admin (Full Access)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Workstation / Bay
                </label>
                <input
                  type="text"
                  placeholder="e.g. Surat Dispatch Desk 1"
                  value={newStaff.station}
                  onChange={(e) => setNewStaff({ ...newStaff, station: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-700">
                    Initial Password (Min 6 chars)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const prefix = (newStaff.name.trim().split(' ')[0] || 'Staff').replace(/[^a-zA-Z]/g, '') || 'Staff';
                      const autoPass = `${prefix}@${Math.floor(1000 + Math.random() * 9000)}`;
                      setNewStaff((prev) => ({ ...prev, password: autoPass }));
                    }}
                    className="text-[11px] font-bold text-pink-700 hover:underline cursor-pointer flex items-center gap-1"
                  >
                    <Sparkles className="w-3 h-3 text-pink-600" />
                    <span>Auto-Generate</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showAddPassword ? 'text' : 'password'}
                    placeholder="Leave empty to auto-generate (e.g. Staff@1234)"
                    value={newStaff.password || ''}
                    onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })}
                    className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAddPassword((prev) => !prev)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showAddPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[10.5px] text-slate-400 mt-1">
                  Staff will use this password to log in. You will receive a copyable credential card after creation.
                </p>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-slate-700 font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-[#b7004d] hover:bg-[#92003d] text-white rounded-xl font-bold flex items-center gap-1.5 shadow-md cursor-pointer transition active:scale-95"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Create Staff Account</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          8. MODAL: STAFF LOGIN CREDENTIALS SLIP (COPY / WHATSAPP SHARE)
      ========================================================================= */}
      {createdCredentials && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5 animate-in zoom-in-95">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center font-black text-xl shadow-2xs">
                ✓
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900">Staff Account Ready!</h3>
                <p className="text-[11px] text-slate-500">Share these login credentials with the staff member</p>
              </div>
            </div>

            {/* Credentials Card Slip */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
              <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                <span className="text-slate-500 font-medium">Staff Name:</span>
                <span className="font-extrabold text-slate-900">{createdCredentials.name}</span>
              </div>
              <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                <span className="text-slate-500 font-medium">Login Email:</span>
                <span className="font-extrabold text-slate-900 font-mono text-[11px]">{createdCredentials.email}</span>
              </div>
              {createdCredentials.phone && (
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-500 font-medium">Mobile Phone:</span>
                  <span className="font-extrabold text-slate-900 font-mono text-[11px]">{createdCredentials.phone}</span>
                </div>
              )}
              <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                <span className="text-slate-500 font-medium">Temporary Password:</span>
                <span className="font-black text-pink-700 font-mono bg-pink-50 px-2.5 py-0.5 rounded-md border border-pink-200 text-xs">
                  {createdCredentials.password}
                </span>
              </div>
              <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                <span className="text-slate-500 font-medium">Assigned Role:</span>
                <span className="font-bold text-slate-800">{createdCredentials.role}</span>
              </div>
              <div className="flex justify-between items-center py-1">
                <span className="text-slate-500 font-medium">Workstation:</span>
                <span className="font-bold text-slate-800">{createdCredentials.station}</span>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const slipText =
                    `*MSHOPPY SUPPLIER STAFF LOGIN*\n\n` +
                    `👤 Name: ${createdCredentials.name}\n` +
                    `📧 Email: ${createdCredentials.email}\n` +
                    `🔑 Password: ${createdCredentials.password}\n` +
                    `🚚 Role: ${createdCredentials.role}\n` +
                    `📍 Station: ${createdCredentials.station}\n\n` +
                    `🌐 Login URL: ${createdCredentials.loginUrl}`;
                  navigator.clipboard.writeText(slipText);
                  toast.success('Credentials copied to clipboard!');
                }}
                className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition shadow-xs active:scale-95"
              >
                <KeyRound className="w-4 h-4 text-pink-400" />
                <span>Copy Credentials to Clipboard</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const slipText =
                    `*MSHOPPY SUPPLIER STAFF LOGIN*\n\n` +
                    `👤 Name: ${createdCredentials.name}\n` +
                    `📧 Email: ${createdCredentials.email}\n` +
                    `🔑 Password: ${createdCredentials.password}\n` +
                    `🚚 Role: ${createdCredentials.role}\n` +
                    `📍 Station: ${createdCredentials.station}\n\n` +
                    `🌐 Login URL: ${createdCredentials.loginUrl}`;
                  const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(slipText)}`;
                  window.open(waUrl, '_blank');
                }}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition shadow-xs active:scale-95"
              >
                <span>📱 Share on WhatsApp</span>
              </button>

              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                className="w-full py-2 text-slate-500 hover:text-slate-800 font-semibold text-xs cursor-pointer text-center"
              >
                Done / Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          9. MODAL: EDIT STAFF MEMBER (NAME, PHONE, WORKSTATION)
      ========================================================================= */}
      {editingMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5 animate-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">
                  <Sliders className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">Edit Staff Member</h3>
                  <p className="text-[11px] text-slate-500">Update full name, phone number, and bay</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditProfile} className="space-y-4 text-xs">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  placeholder="e.g. 9876543210"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Workstation / Bay
                </label>
                <input
                  type="text"
                  placeholder="e.g. Surat Main Office & Dispatch Bay 2"
                  value={editForm.station}
                  onChange={(e) => setEditForm({ ...editForm, station: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingMember(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-slate-700 font-bold hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#b7004d] hover:bg-[#92003d] text-white font-bold rounded-xl transition cursor-pointer shadow-xs active:scale-95"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4B: RESET STAFF PASSWORD MODAL (STORE OWNER)                    */}
      {/* ===================================================================== */}
      {resetPwdMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 flex items-center justify-center">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">Reset Staff Password</h3>
                  <p className="text-[11px] text-slate-500">
                    {resetPwdMember.name} ({resetPwdMember.email})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResetPwdMember(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleResetStaffPasswordSubmit} className="space-y-4 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-bold text-slate-700">New Password (Min 6 chars)</label>
                  <button
                    type="button"
                    onClick={() => {
                      const first = (resetPwdMember.name || 'Staff').trim().split(' ')[0].replace(/[^a-zA-Z]/g, '') || 'Staff';
                      setResetPwdInput(`${first}@${Math.floor(1000 + Math.random() * 9000)}`);
                    }}
                    className="text-[11px] font-bold text-pink-700 hover:underline cursor-pointer"
                  >
                    Auto-Generate
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="Leave empty to auto-generate (e.g. Staff@1234)"
                  value={resetPwdInput}
                  onChange={(e) => setResetPwdInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono font-medium"
                />
                <p className="text-[10.5px] text-slate-400 mt-1">
                  Updates PostgreSQL database immediately. A copyable credential slip will appear after reset.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setResetPwdMember(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-slate-700 font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resettingPwd}
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {resettingPwd ? 'Resetting...' : 'Reset Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4C: CHANGE MY OWN PASSWORD MODAL                                */}
      {/* ===================================================================== */}
      {showChangeMyPwdModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-pink-50 text-pink-700 border border-pink-200 flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">Change My Login Password</h3>
                  <p className="text-[11px] text-slate-500">Update your supplier / staff portal credentials</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowChangeMyPwdModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleChangeMyPasswordSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Current Password</label>
                <input
                  type="password"
                  value={myPwdForm.currentPassword}
                  onChange={(e) => setMyPwdForm({ ...myPwdForm, currentPassword: e.target.value })}
                  placeholder="Enter current password"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">New Password (Min 6 chars) *</label>
                <input
                  type="password"
                  required
                  value={myPwdForm.newPassword}
                  onChange={(e) => setMyPwdForm({ ...myPwdForm, newPassword: e.target.value })}
                  placeholder="Enter new password"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Confirm New Password *</label>
                <input
                  type="password"
                  required
                  value={myPwdForm.confirmPassword}
                  onChange={(e) => setMyPwdForm({ ...myPwdForm, confirmPassword: e.target.value })}
                  placeholder="Re-enter new password"
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-pink-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowChangeMyPwdModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-slate-700 font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={changingMyPwd}
                  className="px-5 py-2 bg-[#b7004d] hover:bg-[#92003d] text-white font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {changingMyPwd ? 'Saving...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
