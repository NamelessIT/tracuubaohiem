import { config } from '../config.js';
import { JsonDataStore } from './JsonDataStore.js';
import { MysqlDataStore as MySQLDataStore } from './mysqlDataStore.js';
// Factory: pick the storage backend from STORE_DRIVER. Today only the JSON
// single-process driver exists; a PostgresDataStore implementing the same
// DataStore contract can be added here without changing any route.
export function createStore() {
  switch (config.storeDriver) {
    case 'json':
      return new JsonDataStore();
    case 'mysql':
      return new MySQLDataStore();
    default:
      throw new Error(`Unknown STORE_DRIVER: ${config.storeDriver}`);
  }
}
