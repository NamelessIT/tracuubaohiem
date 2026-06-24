// Abstract storage contract. Any backend (JSON file now, PostgreSQL later) must
// implement these methods so the rest of the app never depends on the storage
// engine. Swap implementations via createStore() in ./index.js (STORE_DRIVER).
//
// Methods that mutate data must keep the public search/lookup results fresh
// (e.g. bump getGeneration()) and persist durably before resolving.
export class DataStore {
  // --- lifecycle ---
  async init() {
    throw new Error('DataStore.init not implemented');
  }

  // Monotonic counter advanced on every data change; used to key the public
  // search cache so mutations invalidate it instantly.
  getGeneration() {
    throw new Error('DataStore.getGeneration not implemented');
  }

  // --- categories / students (read) ---
  stats() {
    throw new Error('DataStore.stats not implemented');
  }

  categories() {
    throw new Error('DataStore.categories not implemented');
  }

  // Categories the given session may manage (admin = all; staff = owned only),
  // including owner info. Used by the admin UI.
  manageableCategories(_session) {
    throw new Error('DataStore.manageableCategories not implemented');
  }

  async toggleCategoryHidden(_categoryId) {
    throw new Error('DataStore.toggleCategoryHidden not implemented');
  }

  // Returns the raw category record (with ownerId) or undefined.
  findCategory(_categoryId) {
    throw new Error('DataStore.findCategory not implemented');
  }

  // True if the session may manage the given category (admin, or staff owner).
  canManage(_category, _session) {
    throw new Error('DataStore.canManage not implemented');
  }

  // Admin substring search (by mssv/name/lop/nganh), paginated.
  searchStudents(_categoryId, _options) {
    throw new Error('DataStore.searchStudents not implemented');
  }

  // Public exact, full-MSSV lookup only (no enumeration).
  lookupByMssv(_categoryId, _mssv) {
    throw new Error('DataStore.lookupByMssv not implemented');
  }

  // --- categories / students (write) ---
  async addCategory(_name) {
    throw new Error('DataStore.addCategory not implemented');
  }

  async deleteCategory(_categoryId) {
    throw new Error('DataStore.deleteCategory not implemented');
  }

  // Admin-only: assign/clear the owner of a category.
  async setCategoryOwner(_categoryId, _owner) {
    throw new Error('DataStore.setCategoryOwner not implemented');
  }

  async importStudents(_categoryId, _records, _mode) {
    throw new Error('DataStore.importStudents not implemented');
  }

  async upsertStudent(_categoryId, _pathMssv, _record) {
    throw new Error('DataStore.upsertStudent not implemented');
  }

  async deleteStudent(_categoryId, _mssv) {
    throw new Error('DataStore.deleteStudent not implemented');
  }

  // --- users (admin accounts) ---
  hasUsers() {
    throw new Error('DataStore.hasUsers not implemented');
  }

  listUsers() {
    throw new Error('DataStore.listUsers not implemented');
  }

  findUserByUsername(_username) {
    throw new Error('DataStore.findUserByUsername not implemented');
  }

  getUserById(_userId) {
    throw new Error('DataStore.getUserById not implemented');
  }

  // Returns the user record on a correct username + password, else null.
  verifyUser(_username, _password) {
    throw new Error('DataStore.verifyUser not implemented');
  }

  async createUser(_input) {
    throw new Error('DataStore.createUser not implemented');
  }

  async deleteUser(_userId) {
    throw new Error('DataStore.deleteUser not implemented');
  }

  async setUserPassword(_userId, _password) {
    throw new Error('DataStore.setUserPassword not implemented');
  }

  // --- audit log ---
  async appendAudit(_entry) {
    throw new Error('DataStore.appendAudit not implemented');
  }

  async listAudit(_options) {
    throw new Error('DataStore.listAudit not implemented');
  }
}
