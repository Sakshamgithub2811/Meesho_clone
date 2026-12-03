/**
 * Meesho Catalog Quality Score & Price Recommendation Engine
 * Computes deterministic quality scores (1.0 to 10.0) and competitive pricing recommendations.
 */

/**
 * Compute Catalog Quality Score (1.0 - 10.0) based on Meesho's 4 Core Pillars:
 * 1. Image Richness (30%)
 * 2. Description & Specifications (30%)
 * 3. Variant Matrix (20%)
 * 4. Stock Health (20%)
 */
export function computeCatalogQualityScore(product) {
  if (!product) {
    return {
      score: 5.0,
      grade: 'Average',
      badgeColor: 'bg-slate-100 text-slate-700 border-slate-300',
      breakdown: [],
      suggestions: ['Add product details to calculate score.'],
    };
  }

  const suggestions = [];
  const breakdown = [];

  // 1. Image Richness (Max 3.0)
  let imagesCount = 0;
  if (Array.isArray(product.images)) {
    imagesCount = product.images.filter(Boolean).length;
  } else if (typeof product.images === 'string') {
    try {
      const parsed = JSON.parse(product.images);
      imagesCount = Array.isArray(parsed) ? parsed.filter(Boolean).length : 1;
    } catch (_) {
      imagesCount = product.images.split(',').filter(Boolean).length;
    }
  }
  if (imagesCount === 0 && (product.imageUrl || product.image)) imagesCount = 1;

  let imageScore = 0;
  if (imagesCount >= 3) {
    imageScore = 3.0;
  } else if (imagesCount === 2) {
    imageScore = 2.0;
    suggestions.push('Add 1 more angle or close-up fabric/texture photo (3+ photos boost buyer confidence).');
  } else if (imagesCount === 1) {
    imageScore = 1.0;
    suggestions.push('Add at least 2 more product photos showing different angles and packaging.');
  } else {
    suggestions.push('Upload high-resolution product photos.');
  }
  breakdown.push({
    pillar: 'Product Photos',
    score: imageScore,
    max: 3.0,
    status: imagesCount >= 3 ? 'Excellent' : imagesCount === 2 ? 'Fair' : 'Needs Photos',
    detail: `${imagesCount} photo(s) uploaded`,
  });

  // 2. Description & Specifications (Max 3.0)
  const desc = (product.description || '').trim();
  let descScore = 0;
  if (desc.length >= 150) {
    descScore = 3.0;
  } else if (desc.length >= 60) {
    descScore = 2.0;
    suggestions.push('Add material, dimensions, care instructions, and package contents to description.');
  } else if (desc.length > 0) {
    descScore = 1.0;
    suggestions.push('Description is too brief. Detailed descriptions reduce returns by up to 35%.');
  } else {
    suggestions.push('Write a detailed product description with fabric and dimension specifications.');
  }
  breakdown.push({
    pillar: 'Specifications & Info',
    score: descScore,
    max: 3.0,
    status: desc.length >= 150 ? 'Detailed' : desc.length >= 60 ? 'Moderate' : 'Brief',
    detail: `${desc.length} characters written`,
  });

  // 3. Variant Matrix (Max 2.0)
  let variantCount = 0;
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    variantCount = product.variants.length;
  } else if (Array.isArray(product.sizes) && product.sizes.length > 1) {
    variantCount = product.sizes.length;
  } else if (Array.isArray(product.colors) && product.colors.length > 1) {
    variantCount = product.colors.length;
  }

  let variantScore = 0;
  if (variantCount >= 2) {
    variantScore = 2.0;
  } else {
    variantScore = 1.2;
    suggestions.push('Add multiple size (S, M, L, XL) or color options to capture more search filters.');
  }
  breakdown.push({
    pillar: 'Variant Availability',
    score: variantScore,
    max: 2.0,
    status: variantCount >= 2 ? 'Multi-Variant' : 'Standard SKU',
    detail: variantCount >= 2 ? `${variantCount} options` : 'Single variant',
  });

  // 4. Stock Health (Max 2.0)
  const stock = Number(product.stock || 0);
  let stockScore = 0;
  if (stock >= 20) {
    stockScore = 2.0;
  } else if (stock >= 5) {
    stockScore = 1.4;
    suggestions.push('Stock is getting low (less than 20 units). Restock to ensure uninterrupted order inflow.');
  } else if (stock > 0) {
    stockScore = 0.6;
    suggestions.push('Critical low stock! Products with < 5 units lose algorithmic search priority.');
  } else {
    stockScore = 0.0;
    suggestions.push('Out of Stock! Immediately restock to restore catalog visibility.');
  }
  breakdown.push({
    pillar: 'Inventory Availability',
    score: stockScore,
    max: 2.0,
    status: stock >= 20 ? 'Healthy' : stock > 0 ? 'Low Stock' : 'Out of Stock',
    detail: `${stock} units in warehouse`,
  });

  // Calculate composite score (out of 10.0)
  const rawScore = imageScore + descScore + variantScore + stockScore;
  const score = Math.round(rawScore * 10) / 10;

  let grade = 'Needs Optimization';
  let badgeColor = 'bg-amber-100 text-amber-800 border-amber-300';
  let barColor = 'bg-amber-500';

  if (score >= 8.5) {
    grade = 'Excellent ⭐';
    badgeColor = 'bg-emerald-100 text-emerald-800 border-emerald-300';
    barColor = 'bg-emerald-500';
  } else if (score >= 6.5) {
    grade = 'Good 👍';
    badgeColor = 'bg-blue-100 text-blue-800 border-blue-300';
    barColor = 'bg-blue-500';
  }

  return {
    score,
    grade,
    badgeColor,
    barColor,
    breakdown,
    suggestions: suggestions.length > 0 ? suggestions : ['Great job! Catalog meets all Meesho quality benchmarks.'],
  };
}

/**
 * Compute Price Recommendation Engine
 * Suggests Meesho-style price adjustments to maximize sales conversion.
 */
export function computePriceRecommendation(product) {
  if (!product || !product.price) {
    return {
      hasRecommendation: false,
      currentPrice: 0,
      recommendedPrice: 0,
      diff: 0,
      predictedBoost: '0%',
      message: 'No price recommendation available.',
    };
  }

  const currentPrice = Number(product.price);

  // If price is above standard competitive sweet spots, calculate strategic markdown
  if (currentPrice >= 299) {
    let reduction = 30;
    if (currentPrice >= 1200) reduction = 100;
    else if (currentPrice >= 800) reduction = 70;
    else if (currentPrice >= 500) reduction = 40;
    else reduction = 30;

    // Charm pricing ending in 9 (e.g. 469, 399, 299)
    let recommended = currentPrice - reduction;
    recommended = Math.floor(recommended / 10) * 10 + 9;
    if (recommended >= currentPrice) recommended = currentPrice - 10;
    recommended = Math.max(99, recommended);

    const diff = currentPrice - recommended;
    const boostPct = Math.min(40, Math.max(15, Math.round((diff / currentPrice) * 180)));

    return {
      hasRecommendation: true,
      currentPrice,
      recommendedPrice: recommended,
      diff,
      predictedBoost: `+${boostPct}% Orders`,
      message: `Price ₹${diff} kam karne se orders ${boostPct}% badh sakte hain!`,
      subtext: `Target: ₹${recommended} (High buyer conversion in this price tier)`,
    };
  }

  return {
    hasRecommendation: false,
    currentPrice,
    recommendedPrice: currentPrice,
    diff: 0,
    predictedBoost: 'Optimal',
    message: 'Price is already highly competitive in this category.',
    subtext: 'Optimal conversion rate expected',
  };
}
