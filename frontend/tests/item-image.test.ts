import { describe, expect, it } from 'vitest';
import { Cable, Headphones, Laptop, Package, Smartphone, Tablet, Watch } from 'lucide-react';
import { categoryIconFor } from '../src/components/ItemImage';
import { PRODUCT_IMAGE_BUDGET } from '../src/lib/images';
import { ACCESSORY_CATEGORIES, CORE_PRODUCT_CATEGORIES } from '../src/lib/categories';

// The server's item-photo ceiling in characters, shared by products and devices
// (backend/app/routes/sync.py). The picker is what decides whether a photo reaches it, so a
// budget raised past this line makes every upload a conflict.
const SERVER_IMAGE_CEILING = 52_000;

describe('item picture fallback icon', () => {
  it('gives each device family its own shape', () => {
    expect(categoryIconFor('Phones')).toBe(Smartphone);
    expect(categoryIconFor('Laptops')).toBe(Laptop);
    expect(categoryIconFor('Tablets')).toBe(Tablet);
  });

  it('groups the audio and cable accessory lines instead of one grey square each', () => {
    expect(categoryIconFor('Speakers — Bluetooth')).toBe(Headphones);
    expect(categoryIconFor('TWS Earbuds')).toBe(Headphones);
    expect(categoryIconFor('Smartwatches')).toBe(Watch);
    expect(categoryIconFor('Cables & Adapters')).toBe(Cable);
    expect(categoryIconFor('Power Banks')).toBe(Cable);
  });

  it('reads a category the owner typed by hand', () => {
    expect(categoryIconFor('phones')).toBe(Smartphone);
    expect(categoryIconFor('  Gaming Headset ')).toBe(Headphones);
  });

  it('still answers an icon when the category is blank, unknown or invented', () => {
    expect(categoryIconFor()).toBe(Package);
    expect(categoryIconFor('')).toBe(Package);
    expect(categoryIconFor('Curtains')).toBe(Package);
  });

  it('covers every category the app itself offers', () => {
    for (const category of [...CORE_PRODUCT_CATEGORIES, ...ACCESSORY_CATEGORIES]) {
      expect(categoryIconFor(category), category).toBeDefined();
    }
  });
});

describe('item picture size budget', () => {
  it('keeps the encoded data URL inside what the backend accepts', () => {
    expect(PRODUCT_IMAGE_BUDGET.maxBytes).toBeLessThanOrEqual(SERVER_IMAGE_CEILING);
  });

  it('stays square-ish and small enough to sync to every till', () => {
    expect(PRODUCT_IMAGE_BUDGET.maxSide).toBe(320);
    expect(PRODUCT_IMAGE_BUDGET.maxBytes).toBe(50 * 1024);
  });
});

describe('device picture fallback', () => {
  // A serialized unit has no category of its own, so the device forms hand the picker
  // "brand model" and let these words pick the shape a photo would otherwise replace.
  it('reads the family out of a brand-and-model name', () => {
    expect(categoryIconFor('Apple iPhone 15')).toBe(Smartphone);
    expect(categoryIconFor('Apple MacBook Air 13')).toBe(Laptop);
    expect(categoryIconFor('Apple iPad Pro 11')).toBe(Tablet);
    expect(categoryIconFor('Xiaomi Redmi Watch 4')).toBe(Watch);
  });

  it('answers the neutral box for a brand no needle knows', () => {
    expect(categoryIconFor('Infinix Hot 40')).toBe(Package);
    expect(categoryIconFor('Tecno Spark 20')).toBe(Package);
    expect(categoryIconFor(' ')).toBe(Package);
  });
});
