// The translation cache as a file of JSON lines ({key, result}), for the
// command line. The website keeps the same entries in IndexedDB instead.

import { appendFile, readFile } from "node:fs/promises";
import type { BatchResult } from "./translate.ts";

export { cacheWriter, loadCache };

/** Reads a cache file; a missing file is an empty cache. */
async function loadCache(path: string): Promise<Map<string, BatchResult>> {
	const cache = new Map<string, BatchResult>();
	let text = "";
	try {
		text = await readFile(path, "utf8");
	} catch {
		return cache;
	}
	for (const line of text.split("\n")) {
		if (!line.trim()) {
			continue;
		}
		try {
			const { key, result } = JSON.parse(line) as {
				key: string;
				result: BatchResult;
			};
			cache.set(key, result);
		} catch {
			// a line cut short by an interrupted run
		}
	}
	return cache;
}

function cacheWriter(path: string) {
	return async (key: string, result: BatchResult) => {
		await appendFile(path, `${JSON.stringify({ key, result })}\n`, "utf8");
	};
}
