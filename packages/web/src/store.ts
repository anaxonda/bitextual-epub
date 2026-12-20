// Browser storage (IndexedDB), usable from the page and the worker:
// - batches: finished translation batches, so a closed tab or a later run
//   reuses them for free;
// - pending: the book chosen before leaving for OpenRouter's sign-in, so it
//   is still there on return.

import type { BatchResult } from "@bitextual/core/translate.ts";

export { cacheClear, cacheGetAll, cachePut, pendingTake, pendingPut };

type PendingBook = { name: string; bytes: ArrayBuffer };

let opened: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
	opened ??= new Promise((resolve, reject) => {
		const request = indexedDB.open("bitextual-epub", 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore("batches");
			request.result.createObjectStore("pending");
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return opened;
}

async function run<T>(
	store: string,
	mode: IDBTransactionMode,
	action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const database = await db();
	return new Promise((resolve, reject) => {
		const request = action(
			database.transaction(store, mode).objectStore(store),
		);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function cacheGetAll(): Promise<[string, BatchResult][]> {
	try {
		const [keys, values] = await Promise.all([
			run("batches", "readonly", (store) => store.getAllKeys()),
			run("batches", "readonly", (store) => store.getAll()),
		]);
		return keys.map((key, i) => [String(key), values[i] as BatchResult]);
	} catch {
		// private browsing without storage: translate without a cache
		return [];
	}
}

async function cachePut(key: string, result: BatchResult): Promise<void> {
	try {
		await run("batches", "readwrite", (store) => store.put(result, key));
	} catch {
		// storage full or unavailable: the run goes on, uncached
	}
}

async function cacheClear(): Promise<void> {
	await run("batches", "readwrite", (store) => store.clear());
}

async function pendingPut(book: PendingBook, slot = "book"): Promise<void> {
	await run("pending", "readwrite", (store) => store.put(book, slot));
}

async function pendingTake(slot = "book"): Promise<PendingBook | undefined> {
	try {
		const book = await run<PendingBook | undefined>(
			"pending",
			"readonly",
			(store) => store.get(slot),
		);
		await run("pending", "readwrite", (store) => store.delete(slot));
		return book;
	} catch {
		return undefined;
	}
}
