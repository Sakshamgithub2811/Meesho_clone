import {
  LayoutDashboard,
  Package,
  ShoppingCart,
  Truck,
  RotateCcw,
  PlusCircle,
  Store,
  ShieldCheck,
  Banknote,
  LineChart,
  Star,
  Users,
  Crown,
} from 'lucide-react';

export const SUPPLIER_ROLES = {
  SUPPLIER_SUPER_ADMIN: {
    id: 'SUPPLIER_SUPER_ADMIN',
    label: 'Supplier Super Admin',
    shortLabel: 'Super Admin',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    description: 'Platform-wide Supplier Command: Manage all Store Owners, approve registrations, inspect teams & operate any store with 100% access.',
    allowedTabs: [
      'super-admin',
      'overview',
      'inventory',
      'orders',
      'finance',
      'dropship',
      'returns',
      'reviews',
      'add-product',
      'kyc',
      'analytics',
      'profile',
      'staff',
    ],
  },
  OWNER: {
    id: 'OWNER',
    label: 'Store Owner (Admin)',
    shortLabel: 'Admin',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    description: 'Complete Access: Bank KYC, Financial Payouts, Staff Management, Orders & Catalog.',
    allowedTabs: [
      'overview',
      'inventory',
      'orders',
      'finance',
      'dropship',
      'returns',
      'reviews',
      'add-product',
      'kyc',
      'analytics',
      'profile',
      'staff',
    ],
  },
  DISPATCH_STAFF: {
    id: 'DISPATCH_STAFF',
    label: 'Warehouse & Dispatch Staff',
    shortLabel: 'Dispatch Staff',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
    description: 'Orders & Dispatch access: Packing slips, labels & courier manifest. Financial payouts & bank details hidden.',
    allowedTabs: [
      'orders',
      'dropship',
      'returns',
      'staff', // allow accessing staff switcher to test/switch
    ],
  },
  CATALOG_EXECUTIVE: {
    id: 'CATALOG_EXECUTIVE',
    label: 'Catalog & Inventory Executive',
    shortLabel: 'Catalog Staff',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-300',
    description: 'Products & Inventory access: Add new products, update stock & variant matrix. Orders & payouts hidden.',
    allowedTabs: [
      'inventory',
      'add-product',
      'reviews',
      'staff', // allow accessing staff switcher to test/switch
    ],
  },
  FINANCE_ACCOUNTS: {
    id: 'FINANCE_ACCOUNTS',
    label: 'Finance & Accounts Specialist',
    shortLabel: 'Finance Staff',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
    description: 'Finance & Settlement access: Settlements ledger, payout withdrawals & sales analytics.',
    allowedTabs: [
      'overview',
      'finance',
      'analytics',
      'staff',
    ],
  },
  CUSTOM: {
    id: 'CUSTOM',
    label: 'Custom Role',
    shortLabel: 'Custom',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    description: 'Granular permissions configured directly by the Store Owner/Admin.',
    allowedTabs: ['staff'],
  },
};

// Exclusive Super Admin Menu Item (Rendered ONLY for SUPPLIER_SUPER_ADMIN)
export const SUPPLIER_SUPER_ADMIN_MENU_ITEM = {
  id: 'super-admin',
  label: '👑 Super Admin: Stores & Teams',
  icon: Crown,
  path: '/supplier/super-admin',
};

// Categorized Nested Supplier Master Menu (Collapsible Category-Wise Groups)
export const SUPPLIER_MENU = [
  // 1. Overview Hub
  { id: 'overview', label: 'Dashboard Overview', icon: LayoutDashboard, path: '/supplier/dashboard' },

  // 2. Catalog & Products
  {
    id: 'catalog-group',
    label: 'Catalog & Products',
    icon: Package,
    children: [
      { id: 'inventory', label: 'Products & Stock', icon: Package, path: '/supplier/inventory' },
      { id: 'add-product', label: 'Add New Product ➕', icon: PlusCircle, path: '/supplier/products/add' },
      { id: 'reviews', label: 'Ratings & Reviews ⭐', icon: Star, path: '/supplier/reviews' },
    ],
  },

  // 3. Orders & Logistics
  {
    id: 'orders-group',
    label: 'Orders & Logistics',
    icon: ShoppingCart,
    children: [
      { id: 'orders', label: 'Orders & Dispatch', icon: ShoppingCart, path: '/supplier/orders' },
      { id: 'dropship', label: 'Dropship Fulfilment 📦', icon: Truck, path: '/supplier/dropship' },
      { id: 'returns', label: 'Returns & RTO Hub 🔄', icon: RotateCcw, path: '/supplier/returns' },
    ],
  },

  // 4. Finance & Analytics
  {
    id: 'finance-group',
    label: 'Finance & Analytics',
    icon: Banknote,
    children: [
      { id: 'finance', label: 'Settlements & Payouts 💳', icon: Banknote, path: '/supplier/settlements' },
      { id: 'analytics', label: 'Sales Analytics 📊', icon: LineChart, path: '/supplier/analytics' },
    ],
  },

  // 5. Store & Settings
  {
    id: 'settings-group',
    label: 'Store & Settings',
    icon: Store,
    children: [
      { id: 'profile', label: 'Store Profile & Bank', icon: Store, path: '/supplier/profile' },
      { id: 'kyc', label: 'Supplier KYC Hub 🛡️', icon: ShieldCheck, path: '/supplier/kyc' },
      { id: 'staff', label: 'Team & RBAC Permissions 👥', icon: Users, path: '/supplier/staff' },
    ],
  },
];

// Deep find extension on SUPPLIER_MENU so existing single-level lookups match children seamlessly
const _originalFind = SUPPLIER_MENU.find.bind(SUPPLIER_MENU);
SUPPLIER_MENU.find = function (predicate, thisArg) {
  if (predicate.call(thisArg, SUPPLIER_SUPER_ADMIN_MENU_ITEM)) {
    return SUPPLIER_SUPER_ADMIN_MENU_ITEM;
  }
  const match = _originalFind(predicate, thisArg);
  if (match) return match;
  for (const item of this) {
    if (item.children) {
      const childMatch = item.children.find(predicate, thisArg);
      if (childMatch) return childMatch;
    }
  }
  return undefined;
};

const SUBROLE_STORAGE_KEY = 'mshoppy_supplier_subrole';
const PERMISSIONS_STORAGE_KEY = 'mshoppy_supplier_permissions';

/**
 * Get active supplier sub-role from storage (defaults to OWNER)
 */
export function getStoredSupplierSubRole() {
  try {
    // 1. Sync from logged-in supplier user session object if available
    const rawUser = localStorage.getItem('meesho_supplier_user') || localStorage.getItem('supplier');
    if (rawUser) {
      try {
        const u = JSON.parse(rawUser);
        if (u && u.supplierRole && SUPPLIER_ROLES[u.supplierRole]) {
          const storedSubRole = localStorage.getItem(SUBROLE_STORAGE_KEY);
          if (
            !storedSubRole ||
            u.supplierRole === 'SUPPLIER_SUPER_ADMIN' ||
            (u.supplierRole === 'OWNER' && storedSubRole !== 'OWNER')
          ) {
            localStorage.setItem(SUBROLE_STORAGE_KEY, u.supplierRole);
            return u.supplierRole;
          }
        }
      } catch { /* ignore */ }
    }

    const role = localStorage.getItem(SUBROLE_STORAGE_KEY);
    if (role && SUPPLIER_ROLES[role]) return role;
  } catch { /* ignore */ }
  return 'OWNER';
}

/**
 * Set active supplier sub-role in storage
 */
export function setStoredSupplierSubRole(role) {
  try {
    if (role && SUPPLIER_ROLES[role]) {
      localStorage.setItem(SUBROLE_STORAGE_KEY, role);
      window.dispatchEvent(new CustomEvent('supplier_subrole_changed', { detail: role }));
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

/**
 * Get active supplier permissions from storage
 */
export function getStoredSupplierPermissions() {
  try {
    const raw = localStorage.getItem(PERMISSIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return null;
}

/**
 * Set active supplier permissions in storage
 */
export function setStoredSupplierPermissions(permissions) {
  try {
    if (Array.isArray(permissions)) {
      localStorage.setItem(PERMISSIONS_STORAGE_KEY, JSON.stringify(permissions));
      window.dispatchEvent(new CustomEvent('supplier_permissions_changed', { detail: permissions }));
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

/**
 * Get filtered supplier navigation menu based on active role and optional custom permissions
 */
export function getSupplierMenuForRole(role = 'OWNER', customPermissions = null) {
  const isSuperAdmin = String(role).toUpperCase() === 'SUPPLIER_SUPER_ADMIN';
  const perms = isSuperAdmin ? null : (customPermissions || getStoredSupplierPermissions());
  const roleConfig = SUPPLIER_ROLES[role] || SUPPLIER_ROLES.OWNER;
  const allowed = new Set(
    Array.isArray(perms) && perms.length > 0
      ? perms
      : roleConfig.allowedTabs
  );

  const baseItems = SUPPLIER_MENU.map((item) => {
    if (item.id === 'overview') {
      return allowed.has('overview') ? item : null;
    }
    if (item.children && Array.isArray(item.children)) {
      const allowedChildren = item.children.filter((c) => allowed.has(c.id));
      if (allowedChildren.length > 0) {
        return { ...item, children: allowedChildren };
      }
      return null;
    }
    return allowed.has(item.id) ? item : null;
  }).filter(Boolean);

  if (isSuperAdmin) {
    return [SUPPLIER_SUPER_ADMIN_MENU_ITEM, ...baseItems];
  }

  return baseItems;
}

/**
 * Check if a tab is allowed for a given role and optional custom permissions
 */
export function isTabAllowedForRole(tabId, role = 'OWNER', customPermissions = null) {
  const isSuperAdmin = String(role).toUpperCase() === 'SUPPLIER_SUPER_ADMIN';
  if (tabId === 'super-admin') return isSuperAdmin;
  if (isSuperAdmin) return true;
  if (tabId === 'staff') return true;
  const perms = customPermissions || getStoredSupplierPermissions();
  if (Array.isArray(perms) && perms.length > 0) {
    return perms.includes(tabId);
  }
  const roleConfig = SUPPLIER_ROLES[role] || SUPPLIER_ROLES.OWNER;
  return roleConfig.allowedTabs.includes(tabId);
}
