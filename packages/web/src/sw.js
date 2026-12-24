// Keeps the site working offline once visited. The site's files are one
// version (named by their contents): a new version is fetched in the
// background and waits until the page asks for it, so a page never mixes
// two versions. Word lists, examples and the voice engine are kept once fetched. Requests to
// other sites (translation providers, Wiktionary) are left alone.

const VERSION = "__VERSION__";
const FILES = __FILES__;
const SITE = `site-${VERSION}`;
const EXTRA = "extra";

self.addEventListener("install", (event) => {
	event.waitUntil(caches.open(SITE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter((key) => key.startsWith("site-") && key !== SITE)
						.map((key) => caches.delete(key)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("message", (event) => {
	if (event.data === "skip-waiting") {
		self.skipWaiting();
	}
});

self.addEventListener("fetch", (event) => {
	const request = event.request;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== location.origin) {
		return;
	}
	event.respondWith(
		(async () => {
			const site = await caches.open(SITE);
			const own =
				(await site.match(request, { ignoreSearch: true })) ??
				(request.mode === "navigate" && url.pathname.endsWith("/")
					? await site.match("index.html")
					: undefined);
			if (own) {
				return own;
			}
			const extra = await caches.open(EXTRA);
			try {
				const response = await fetch(request);
				if (
					response.ok &&
					/\/(dictionaries|examples|speech)\//u.test(url.pathname)
				) {
					await extra.put(request, response.clone());
				}
				return response;
			} catch (error) {
				const kept = await extra.match(request, { ignoreSearch: true });
				if (kept) {
					return kept;
				}
				throw error;
			}
		})(),
	);
});
