import crypto from 'node:crypto';

export function normalizeText(value) {
  return String(value ?? '').trim();
}

// Strips Vietnamese diacritics and uppercases so search is accent-insensitive.
export function normalizeForSearch(value) {
  return normalizeText(value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase();
}

export function clampText(value, maxLength) {
  return normalizeText(value).slice(0, maxLength);
}

export function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}
