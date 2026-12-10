export const COLOR_HEX_MAP = {
  black: '#111827',
  white: '#FFFFFF',
  red: '#EF4444',
  maroon: '#800000',
  blue: '#2563EB',
  'navy blue': '#1E3A8A',
  'sky blue': '#38BDF8',
  green: '#10B981',
  'pista green': '#93C572',
  yellow: '#FACC15',
  pink: '#EC4899',
  'baby pink': '#FBCFE8',
  purple: '#A855F7',
  orange: '#F97316',
  grey: '#6B7280',
  gray: '#6B7280',
  beige: '#D2B48C',
  gold: '#D4AF37',
  silver: '#E5E7EB',
};

export const resolveColorHex = (colorName) => {
  if (!colorName) return '#94A3B8';
  const clean = colorName.trim().toLowerCase();
  return COLOR_HEX_MAP[clean] || '#64748B';
};
