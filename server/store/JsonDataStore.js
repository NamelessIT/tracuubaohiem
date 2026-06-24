import { existsSync } from 'node:fs';
import { copyFile, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { config, ROLES, DEFAULT_ROLE } from '../config.js';
import { clampText, makeId, normalizeForSearch } from '../lib/text.js';
import { SEARCH_INDEX, normalizeStudent, publicStudent, studentSearchText } from '../lib/students.js';
import { writeJsonAtomic, appendLine } from '../lib/fsAtomic.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { searchCache } from '../cache/searchCache.js';
import { DataStore } from './DataStore.js';

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

export class JsonDataStore extends DataStore {
  constructor() {
    super();
    this.studentsFile = config.studentsFile;
    this.usersFile = config.usersFile;
    this.auditFile = config.auditFile;
    this.backupDir = config.backupDir;
    this.maxImportRecords = config.maxImportRecords;

    this.data = { categories: [], students: [] };
    this.categoryById = new Map();
    this.studentsByCategory = new Map();
    this.studentByKey = new Map(); // `${categoryId}:${mssv}` -> student
    this.generation = 0;

    this.users = [];
    this.userById = new Map();
    this.userByUsername = new Map(); // lowercased username -> user

    this.writeQueue = Promise.resolve();
    this.userWriteQueue = Promise.resolve();
    this.auditQueue = Promise.resolve();
  }

  getGeneration() {
    return this.generation;
  }

  async init() {
    await mkdir(config.dataDir, { recursive: true });
    await mkdir(this.backupDir, { recursive: true });
    await this.loadStudents();
    await this.loadUsers();
    await this.seedAdminIfEmpty();
  }

  // ---------------------------------------------------------------- students
  async loadStudents() {
    if (!existsSync(this.studentsFile)) {
      await writeFile(this.studentsFile, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    }

    const raw = await readFile(this.studentsFile, 'utf8');
    let parsed;
    let migrated = false;

    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { categories: [], students: [] };
      migrated = true;
    }

    if (Array.isArray(parsed)) {
      const now = new Date().toISOString();
      const defaultCategory = { id: 'cat_default', name: 'Chưa phân loại', createdAt: now, updatedAt: now };
      parsed = {
        categories: [defaultCategory],
        students: parsed.map((student) => ({ ...normalizeStudent(student), categoryId: defaultCategory.id }))
      };
      migrated = true;
    }

    this.data = {
      categories: Array.isArray(parsed.categories)
        ? parsed.categories.map((category) => ({
            id: clampText(category.id, 80) || makeId('cat'),
            name: clampText(category.name, 120) || 'Chưa đặt tên',
            // Owner of the category. Staff may only manage categories they own;
            // admin manages all. Legacy categories without an owner are
            // admin-only (no staff owns them).
            ownerId: clampText(category.ownerId, 80),
            ownerName: clampText(category.ownerName, 120),
            createdAt: category.createdAt || new Date().toISOString(),
            hidden: Boolean(category.hidden),
            updatedAt: category.updatedAt || category.createdAt || new Date().toISOString()
          }))
        : [],
      students: Array.isArray(parsed.students)
        ? parsed.students
            .map((student) => ({ ...normalizeStudent(student), categoryId: clampText(student.categoryId, 80) }))
            .filter((student) => student.categoryId && student.mssv)
        : []
    };
    this.rebuildIndexes();

    if (migrated) {
      await this.persist({ backup: true, reason: 'migration' });
    }
  }

  rebuildIndexes() {
    this.categoryById = new Map(this.data.categories.map((category) => [category.id, category]));
    this.studentsByCategory = new Map();
    this.studentByKey = new Map();

    for (const student of this.data.students) {
      if (!this.categoryById.has(student.categoryId)) continue;
      // Precompute normalized search text once per (re)build so the admin list
      // does a cheap substring scan instead of NFD-normalizing every student.
      student[SEARCH_INDEX] = studentSearchText(student);
      this.studentByKey.set(`${student.categoryId}:${student.mssv}`, student);
      const list = this.studentsByCategory.get(student.categoryId) || [];
      list.push(student);
      this.studentsByCategory.set(student.categoryId, list);
    }

    for (const list of this.studentsByCategory.values()) {
      list.sort((a, b) => a.mssv.localeCompare(b.mssv));
    }

    // Data changed: advance generation and drop cached searches.
    this.generation += 1;
    searchCache.clear();
  }

  async persist({ backup = false, reason = 'write' } = {}) {
    const nextWrite = this.writeQueue.then(async () => {
      if (backup && existsSync(this.studentsFile)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await copyFile(this.studentsFile, path.join(this.backupDir, `students-${stamp}-${reason}.json`));
      }
      await writeJsonAtomic(this.studentsFile, this.data);
    });

    this.writeQueue = nextWrite.catch(() => {});
    return nextWrite;
  }

  stats() {
    const latestUpdate = this.data.students.reduce((latest, student) => {
      if (!student.updatedAt) return latest;
      return !latest || student.updatedAt > latest ? student.updatedAt : latest;
    }, '');

    return { total: this.data.students.length, categories: this.data.categories.length, latestUpdate };
  }

  categorySummary(category) {
    const students = this.studentsByCategory.get(category.id) || [];
    const latestUpdate = students.reduce((latest, student) => {
      if (!student.updatedAt) return latest;
      return !latest || student.updatedAt > latest ? student.updatedAt : latest;
    }, category.updatedAt || category.createdAt || '');
    return { students, latestUpdate };
  }

  // Public list: never exposes owner info.
  categories() {
    return this.data.categories.map((category) => {
      const { students, latestUpdate } = this.categorySummary(category);
      return {
        id: category.id,
        name: category.name,
        createdAt: category.createdAt,
        studentCount: students.length,
        updatedAt: latestUpdate
      };
    });
  }

  // Admin list: categories the session may manage (admin = all; staff = owned),
  // including owner info for display.
  manageableCategories(session) {
    return this.data.categories
      .filter((category) => this.canManage(category, session))
      .map((category) => {
        const { students, latestUpdate } = this.categorySummary(category);
        return {
          id: category.id,
          name: category.name,
          ownerId: category.ownerId || '',
          ownerName: category.ownerName || '',
          createdAt: category.createdAt,
          studentCount: students.length,
          updatedAt: latestUpdate
        };
      });
  }

  canManage(category, session) {
    if (!session) return false;
    if (session.role === 'admin') return true;
    return Boolean(category.ownerId) && category.ownerId === session.sub;
  }

  findCategory(categoryId) {
    return this.categoryById.get(categoryId);
  }

  ensureCategory(categoryId) {
    const category = this.categoryById.get(categoryId);
    if (!category) throw httpError('Mục không tồn tại.', 404);
    return category;
  }

  searchStudents(categoryId, { query = '', limit = 20, cursor = 0 } = {}) {
    this.ensureCategory(categoryId);
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const safeCursor = Math.max(Number(cursor) || 0, 0);
    const normalizedQuery = normalizeForSearch(query);
    const list = this.studentsByCategory.get(categoryId) || [];
    const filtered = normalizedQuery
      ? list.filter((student) => (student[SEARCH_INDEX] || studentSearchText(student)).includes(normalizedQuery))
      : list;
    const page = filtered.slice(safeCursor, safeCursor + safeLimit).map(publicStudent);
    const nextCursor = safeCursor + safeLimit < filtered.length ? String(safeCursor + safeLimit) : null;

    return { students: page, total: filtered.length, nextCursor };
  }

  lookupByMssv(categoryId, mssv) {
    this.ensureCategory(categoryId);
    const clean = clampText(mssv, 40).toUpperCase();
    const student = clean ? this.studentByKey.get(`${categoryId}:${clean}`) : undefined;
    const students = student ? [publicStudent(student)] : [];
    return { students, total: students.length, nextCursor: null };
  }

  async addCategory(name, owner = {}) {
    const cleanName = clampText(name, 120);
    if (!cleanName) throw httpError('Vui lòng nhập tên mục.', 400);

    const duplicate = this.data.categories.find(
      (category) => normalizeForSearch(category.name) === normalizeForSearch(cleanName)
    );
    if (duplicate) throw httpError('Mục này đã tồn tại.', 409);

    const now = new Date().toISOString();
    const category = {
      id: makeId('cat'),
      name: cleanName,
      ownerId: clampText(owner.id, 80),
      ownerName: clampText(owner.name, 120),
      createdAt: now,
      updatedAt: now
    };
    this.data.categories.push(category);
    this.rebuildIndexes();
    await this.persist();
    return category;
  }

  async deleteCategory(categoryId) {
    this.ensureCategory(categoryId);
    this.data.categories = this.data.categories.filter((category) => category.id !== categoryId);
    this.data.students = this.data.students.filter((student) => student.categoryId !== categoryId);
    this.rebuildIndexes();
    await this.persist({ backup: true, reason: 'delete-category' });
  }

  // Admin-only: assign/clear the owner of a category. Empty owner => admin-only.
  async setCategoryOwner(categoryId, owner = {}) {
    const category = this.ensureCategory(categoryId);
    category.ownerId = clampText(owner.id, 80);
    category.ownerName = clampText(owner.name, 120);
    category.updatedAt = new Date().toISOString();
    await this.persist();
    return { id: category.id, name: category.name, ownerId: category.ownerId, ownerName: category.ownerName };
  }

  async importStudents(categoryId, records, mode) {
    this.ensureCategory(categoryId);

    if (!Array.isArray(records)) throw httpError('Dữ liệu import không hợp lệ.', 400);
    if (records.length > this.maxImportRecords) {
      throw httpError(`File vượt quá giới hạn ${this.maxImportRecords.toLocaleString('vi-VN')} dòng.`, 413);
    }

    const incoming = records.map(normalizeStudent).filter((student) => student.mssv);
    if (!incoming.length) throw httpError('File chưa có dòng hợp lệ hoặc thiếu cột MSSV.', 400);

    if (mode === 'replace') {
      this.data.students = this.data.students.filter((student) => student.categoryId !== categoryId);
    }

    const byScopedKey = new Map(this.data.students.map((student) => [`${student.categoryId}:${student.mssv}`, student]));

    for (const student of incoming) {
      byScopedKey.set(`${categoryId}:${student.mssv}`, {
        ...byScopedKey.get(`${categoryId}:${student.mssv}`),
        ...student,
        categoryId
      });
    }

    const category = this.categoryById.get(categoryId);
    category.updatedAt = new Date().toISOString();
    this.data.students = [...byScopedKey.values()].sort((a, b) => {
      const categoryCompare = a.categoryId.localeCompare(b.categoryId);
      return categoryCompare || a.mssv.localeCompare(b.mssv);
    });
    this.rebuildIndexes();
    await this.persist({ backup: mode === 'replace', reason: mode === 'replace' ? 'replace-import' : 'append-import' });

    return { imported: incoming.length, total: this.data.students.length };
  }

  async upsertStudent(categoryId, pathMssv, record) {
    this.ensureCategory(categoryId);
    const student = normalizeStudent(record);
    const oldMssv = clampText(pathMssv, 40).toUpperCase();

    if (!student.mssv) throw httpError('Vui lòng nhập MSSV.', 400);

    const currentIndex = this.data.students.findIndex(
      (item) => item.categoryId === categoryId && item.mssv === oldMssv
    );
    const targetIndex = this.data.students.findIndex(
      (item) => item.categoryId === categoryId && item.mssv === student.mssv
    );

    if (targetIndex >= 0 && currentIndex >= 0 && targetIndex !== currentIndex) {
      throw httpError('MSSV mới đã tồn tại trong mục này.', 409);
    }

    if (currentIndex >= 0) {
      this.data.students[currentIndex] = { ...this.data.students[currentIndex], ...student, categoryId };
    } else if (targetIndex >= 0) {
      this.data.students[targetIndex] = { ...this.data.students[targetIndex], ...student, categoryId };
    } else {
      this.data.students.push({ ...student, categoryId });
    }

    const category = this.categoryById.get(categoryId);
    category.updatedAt = new Date().toISOString();
    this.rebuildIndexes();
    await this.persist();
    return { student: publicStudent(student), total: this.data.students.length };
  }

  async deleteStudent(categoryId, mssv) {
    this.ensureCategory(categoryId);
    const cleanMssv = clampText(mssv, 40).toUpperCase();
    const before = this.data.students.length;
    this.data.students = this.data.students.filter(
      (student) => !(student.categoryId === categoryId && student.mssv === cleanMssv)
    );

    if (before === this.data.students.length) {
      throw httpError('Không tìm thấy sinh viên để xóa trong mục này.', 404);
    }

    const category = this.categoryById.get(categoryId);
    category.updatedAt = new Date().toISOString();
    this.rebuildIndexes();
    await this.persist({ backup: true, reason: 'delete-student' });
    return { deleted: cleanMssv, total: this.data.students.length };
  }

  // ------------------------------------------------------------------- users
  async loadUsers() {
    if (!existsSync(this.usersFile)) {
      this.users = [];
      this.rebuildUserIndexes();
      return;
    }
    const raw = await readFile(this.usersFile, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { users: [] };
    }
    this.users = Array.isArray(parsed.users) ? parsed.users : [];
    this.rebuildUserIndexes();
  }

  rebuildUserIndexes() {
    this.userById = new Map(this.users.map((user) => [user.id, user]));
    this.userByUsername = new Map(this.users.map((user) => [user.username.toLowerCase(), user]));
  }

  async persistUsers() {
    const nextWrite = this.userWriteQueue.then(() => writeJsonAtomic(this.usersFile, { users: this.users }));
    this.userWriteQueue = nextWrite.catch(() => {});
    return nextWrite;
  }

  async seedAdminIfEmpty() {
    if (this.users.length > 0) return;
    const { username, password } = config.seedAdmin;
    if (!username || !password) return;
    await this.createUser({ username, password, role: 'admin', createdBy: 'system' });
  }

  hasUsers() {
    return this.users.length > 0;
  }

  listUsers() {
    return this.users.map(publicUser);
  }

  findUserByUsername(username) {
    return this.userByUsername.get(clampText(username, 120).toLowerCase());
  }

  getUserById(userId) {
    return this.userById.get(userId);
  }

  async createUser({ username, password, role = DEFAULT_ROLE, createdBy = '' } = {}) {
    const cleanUsername = clampText(username, 120);
    if (cleanUsername.length < 3) throw httpError('Tên đăng nhập tối thiểu 3 ký tự.', 400);
    if (String(password || '').length < 6) throw httpError('Mật khẩu tối thiểu 6 ký tự.', 400);
    const cleanRole = ROLES.includes(role) ? role : DEFAULT_ROLE;

    if (this.userByUsername.has(cleanUsername.toLowerCase())) {
      throw httpError('Tên đăng nhập đã tồn tại.', 409);
    }

    const user = {
      id: makeId('usr'),
      username: cleanUsername,
      role: cleanRole,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
      createdBy: clampText(createdBy, 120)
    };
    this.users.push(user);
    this.rebuildUserIndexes();
    await this.persistUsers();
    return publicUser(user);
  }

  verifyUser(username, password) {
    const user = this.findUserByUsername(username);
    if (!user) return null;
    if (!verifyPassword(password, user.passwordHash)) return null;
    return user;
  }

  async deleteUser(userId) {
    const user = this.userById.get(userId);
    if (!user) throw httpError('Không tìm thấy người dùng.', 404);

    const admins = this.users.filter((item) => item.role === 'admin');
    if (user.role === 'admin' && admins.length <= 1) {
      throw httpError('Không thể xóa quản trị viên cuối cùng.', 409);
    }

    this.users = this.users.filter((item) => item.id !== userId);
    this.rebuildUserIndexes();
    await this.persistUsers();

    // Release categories owned by the deleted user so they become unassigned
    const ownedCategories = this.data.categories.filter((cat) => cat.ownerId === userId);
    if (ownedCategories.length > 0) {
      const now = new Date().toISOString();
      for (const cat of ownedCategories) {
        cat.ownerId = '';
        cat.ownerName = '';
        cat.updatedAt = now;
      }
      this.rebuildIndexes();
      await this.persist({ backup: false, reason: 'user-delete-unassign' });
    }

    return { deleted: user.username };
  }

  async setUserPassword(userId, password) {
    const user = this.userById.get(userId);
    if (!user) throw httpError('Không tìm thấy người dùng.', 404);
    if (String(password || '').length < 6) throw httpError('Mật khẩu tối thiểu 6 ký tự.', 400);
    user.passwordHash = hashPassword(password);
    await this.persistUsers();
    return { updated: user.username };
  }

  // ------------------------------------------------------------------- audit
  async appendAudit(entry) {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
    const next = this.auditQueue.then(() => appendLine(this.auditFile, line));
    this.auditQueue = next.catch(() => {});
    return next;
  }

  async listAudit({ limit = 50, cursor = 0 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const safeCursor = Math.max(Number(cursor) || 0, 0);
    if (!existsSync(this.auditFile)) return { entries: [], total: 0, nextCursor: null };

    const raw = await readFile(this.auditFile, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    const parsed = [];
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        // skip corrupt lines
      }
    }
    parsed.reverse(); // newest first
    const page = parsed.slice(safeCursor, safeCursor + safeLimit);
    const nextCursor = safeCursor + safeLimit < parsed.length ? String(safeCursor + safeLimit) : null;
    return { entries: page, total: parsed.length, nextCursor };
  }
}
