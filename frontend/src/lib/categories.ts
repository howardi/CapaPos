export const CORE_PRODUCT_CATEGORIES = [
  'Phones',
  'Laptops',
  'Tablets',
  'Audio & Speakers',
  'Accessories',
  'Spare Parts',
];

export const ACCESSORY_CATEGORIES = [
  'Speakers — Bluetooth',
  'Speakers — Soundbar',
  'Speakers — Party',
  'Speakers — Bookshelf',
  'Speakers — Portable',
  'Speakers — Smart',
  'Smartwatches',
  'TWS Earbuds',
  'Headphones',
  'Earphones — Wired',
  'Power Banks',
  'Drones',
  'Smart Home',
  'Gaming',
  'Cables & Adapters',
  'Chargers',
  'Phone Cases',
  'Screen Protectors',
  'Memory Cards & Storage',
  'Batteries',
  'Other Accessories',
];

export const PRODUCT_CATEGORY_SUGGESTIONS = Array.from(
  new Set([...CORE_PRODUCT_CATEGORIES, ...ACCESSORY_CATEGORIES]),
);
