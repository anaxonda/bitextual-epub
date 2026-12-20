// Browser storage (IndexedDB), usable from the page and the worker:
// - batches: finished translation batches, so a closed tab or a later run
//   reuses them for free;
// - pending: the book chosen before leaving for OpenRouter's sign-in, so it
//   is still there on return;
// - books and bookdata: the library, each book's details apart from its
//   file, so listing the library doesn't load every book;
// - originals: the EPUB a book came from, as it was uploaded, once the
//   book's own copy differs from it (until then the book is the original).

import type { BatchResult } from "@bitextual/core/translate.ts";
import type { BookInfo } from "./engine.ts";

export {
	createStore,
	cacheClear,
	cacheGetAll,
	cachePut,
	libraryDelete,
	libraryGet,
	libraryGetOriginal,
	libraryList,
	libraryPut,
	libraryReplace,
	libraryStoredOriginal,
	libraryTouch,
	pendingTake,
	pendingPut,
};
export type { LibraryBook, Store };

type LibraryBook = BookInfo & {
	id: string;
	added: number;
	opened: number;
	size: number;
	/**
	 * The book it came from is kept: a plain EPUB (a new translation can be
	 * made from it) or a bilingual one. Unset for a web reader file.
	 */
	original?: "plain" | "bilingual";
};

type PendingBook = { name: string; bytes: ArrayBuffer };

type Store = ReturnType<typeof createStore>;

/**
 * The stores in one IndexedDB database: the website's is "bitextual-epub";
 * the browser bundle (lib.ts) keeps its own unless told otherwise.
 */
function createStore(name: string) {
	let opened: Promise<IDBDatabase> | undefined;

	function db(): Promise<IDBDatabase> {
		opened ??= new Promise((resolve, reject) => {
			const request = indexedDB.open(name, 3);
			request.onupgradeneeded = () => {
				for (const store of [
					"batches",
					"pending",
					"books",
					"bookdata",
					"originals",
				]) {
					if (!request.result.objectStoreNames.contains(store)) {
						request.result.createObjectStore(store);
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

	/** The EPUB the book came from, as uploaded. */
	async function libraryGetOriginal(
		book: LibraryBook,
	): Promise<Uint8Array | undefined> {
		if (!book.original) {
			return undefined;
		}
		return (await libraryStoredOriginal(book.id)) ?? libraryGet(book.id);
	}

	/** The original only where it is kept apart from the book's own copy. */
	async function libraryStoredOriginal(
		id: string,
	): Promise<Uint8Array | undefined> {
		const data = await run<ArrayBuffer | undefined>(
			"originals",
			"readonly",
			(store) => store.get(id),
		);
		return data ? new Uint8Array(data) : undefined;
	}

	/** Keeps a book, and the EPUB it came from when that differs from it. */
	async function libraryPut(
		book: LibraryBook,
		data: Uint8Array,
		original?: Uint8Array,
	): Promise<void> {
		const database = await db();
		await new Promise<void>((resolve, reject) => {
			const transaction = database.transaction(
				["books", "bookdata", "originals"],
				"readwrite",
			);
			transaction.objectStore("bookdata").put(data.slice().buffer, book.id);
			transaction.objectStore("books").put(book, book.id);
			if (original) {
				transaction
					.objectStore("originals")
					.put(original.slice().buffer, book.id);
			}
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error);
		});
	}

	/**
	 * A book's copy replaced by a new one (a translation added), the copy it
	 * had kept as its original if it was the original until now.
	 */
	async function libraryReplace(
		book: LibraryBook,
		data: Uint8Array,
	): Promise<void> {
		const database = await db();
		await new Promise<void>((resolve, reject) => {
			const transaction = database.transaction(
				["books", "bookdata", "originals"],
				"readwrite",
			);
			const originals = transaction.objectStore("originals");
			const bookdata = transaction.objectStore("bookdata");
			const write = () => bookdata.put(data.slice().buffer, book.id);
			if (book.original) {
				const has = originals.getKey(book.id);
				has.onsuccess = () => {
					if (has.result != null) {
						write();
						return;
					}
					const old = bookdata.get(book.id);
					old.onsuccess = () => {
						if (old.result) {
							originals.put(old.result, book.id);
						}
						write();
					};
				};
			} else {
				write();
			}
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
				["books", "bookdata", "originals"],
				"readwrite",
			);
			for (const name of ["books", "bookdata", "originals"]) {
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

	return {
		cacheClear,
		cacheGetAll,
		cachePut,
		libraryDelete,
		libraryGet,
		libraryGetOriginal,
		libraryList,
		libraryPut,
		libraryReplace,
		libraryStoredOriginal,
		libraryTouch,
		pendingTake,
		pendingPut,
	};
}

const {
	cacheClear,
	cacheGetAll,
	cachePut,
	libraryDelete,
	libraryGet,
	libraryGetOriginal,
	libraryList,
	libraryPut,
	libraryReplace,
	libraryStoredOriginal,
	libraryTouch,
	pendingTake,
	pendingPut,
} = createStore("bitextual-epub");
