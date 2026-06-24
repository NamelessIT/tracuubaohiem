import { clampText, normalizeForSearch } from './text.js';

// Symbol key so the precomputed search text is never serialized to disk,
// returned to clients, or copied through object spreads on string keys.
export const SEARCH_INDEX = Symbol('searchIndex');

export function studentSearchText(student) {
  return normalizeForSearch(`${student.mssv} ${student.hoTen} ${student.lop} ${student.nganh}`);
}

export function normalizeStudent(record = {}) {
  const normalized = {};

  normalized.mssv = clampText(record.mssv, 40).toUpperCase();
  normalized.hoTen = clampText(record.hoTen, 160);
  normalized.lop = clampText(record.lop, 80);
  normalized.nganh = clampText(record.nganh, 120);
  normalized.khoa = clampText(record.khoa, 120);
  normalized.email = clampText(record.email, 160);
  normalized.sdt = clampText(record.sdt, 40);
  normalized.trangThai = clampText(record.trangThai, 120);
  normalized.ghiChu = clampText(record.ghiChu, 500);

  for (const [key, value] of Object.entries(record)) {
    if (key in normalized || key === 'categoryId' || key === 'updatedAt') continue;
    const cleanKey = clampText(key, 60);
    if (cleanKey) normalized[cleanKey] = clampText(value, 500);
  }

  normalized.updatedAt = new Date().toISOString();
  return normalized;
}

export function publicStudent(student) {
  const { categoryId, updatedAt, ...rest } = student;
  return rest;
}
