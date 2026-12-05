export interface PhotoRecord {
  id: string;
  role: "upload" | "generated";
  blob: Blob;
  mime: string;
  createdAt: string;
}

export interface SettingRecord {
  key: string;
  value: string;
}

export interface ItemRecord {
  id: string;
  category: string;
  name: string;
  photoId?: string;
  createdAt: string;
}

export interface OutfitLayer {
  itemId: string;
  x: number;
  y: number;
}

export interface OutfitItem {
  id: string;
  category: string;
  name: string;
  photoId?: string;
}

export interface OutfitRecord {
  id: string;
  name: string;
  backgroundPhotoId: string;
  layers: OutfitLayer[];
  items: OutfitItem[];
  imageId: string;
  createdAt: string;
}

const DB_NAME = "my-freestyle";
const DB_VERSION = 1;
const STORES = ["photos", "settings", "items", "outfits"] as const;

let dbPromise: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of STORES) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, { keyPath: store === "settings" ? "key" : "id" });
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("indexeddb_open_failed"));
    });
  }
  return dbPromise;
}

export async function putRecord(storeName: string, value: unknown): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(value);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("indexeddb_write_failed"));
  });
}

export async function getRecord<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return await new Promise<T | undefined>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error ?? new Error("indexeddb_read_failed"));
  });
}

export async function getAllRecords<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return await new Promise<T[]>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error ?? new Error("indexeddb_read_failed"));
  });
}

export async function deleteRecord(storeName: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("indexeddb_delete_failed"));
  });
}
