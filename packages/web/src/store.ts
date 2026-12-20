// Browser storage (IndexedDB), usable from the page and the worker:
// - batches: finished translation batches, so a closed tab or a later run
//   reuses them for free;
// - pending: the book chosen before leaving for OpenRouter's sign-in, so it
//   is still there on return;
// - books and bookdata: the library, each book's details apart from its
//   file, so listing the library doesn't load every book.

import type { BatchResult } from "@bitextual/core/translate.ts";
import type { BookInfo } from "./worker.ts";

export {
	cacheClear,
	cacheGetAll,
	cachePut,
	libraryDelete,
	libraryGet,
	libraryList,
	libraryPut,
	libraryTouch,
	pendingTake,
	pendingPut,
};
export type { LibraryBook };

type LibraryBook = BookInfo & {
	id: string;
	added: number;
	opened: number;
	size: number;
};

type PendingBook = { name: string; bytes: ArrayBuffer };

let opened: Promise<IDBDatabase> | undefined;

function db(): Promise<IDBDatabase> {
	opened ??= new Promise((resolve, reject) => {
		const request = indexedDB.open("bitextual-epub", 2);
		request.onupgradeneeded = () => {
			for (const name of ["batches", "pending", "books", "bookdata"]) {
				if (!request.result.objectStoreNames.contains(name)) {
					request.result.createObjectStore(name);
				}
			}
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

async function libraryList(): Promise<LibraryBook[]> {
	try {
		const books = await run<LibraryBook[]>("books", "readonly", (store) =>
			store.getAll(),
		);
		return books.sort((a, b) => b.opened - a.opened);
	} catch {
		return [];
	}
}

async function libraryGet(id: string): Promise<Uint8Array | undefined> {
	const data = await run<ArrayBuffer | undefined>(
		"bookdata",
		"readonly",
		(store) => store.get(id),
	);
	return data ? new Uint8Array(data) : undefined;
}

async function libraryPut(book: LibraryBook, data: Uint8Array): Promise<void> {
	const database = await db();
	await new Promise<void>((resolve, reject) => {
		const transaction = database.transaction(
			["books", "bookdata"],
			"readwrite",
		);
		transaction.objectStore("bookdata").put(data.slice().buffer, book.id);
		transaction.objectStore("books").put(book, book.id);
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
		transaction.onabort = () => reject(transaction.error);
	});
}

async function libraryDelete(id?: string): Promise<void> {
	const database = await db();
	await new Promise<void>((resolve, reject) => {
		const transaction = database.transaction(
			["books", "bookdata"],
			"readwrite",
		);
		for (const name of ["books", "bookdata"]) {
			const store = transaction.objectStore(name);
			if (id == null) {
				store.clear();
			} else {
				store.delete(id);
			}
		}
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
}

async function libraryTouch(id: string): Promise<void> {
	const book = await run<LibraryBook | undefined>(
		"books",
		"readonly",
		(store) => store.get(id),
	);
	if (book) {
		book.opened = Date.now();
		await run("books", "readwrite", (store) => store.put(book, id));
	}
}
