// A small static server for trying the built site: node tools/serve.ts [port]

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist");
const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".css": "text/css",
	".wasm": "application/wasm",
	".svg": "image/svg+xml",
	".png": "image/png",
	".webmanifest": "application/manifest+json",
	".zip": "application/zip",
	".map": "application/json",
	".dic": "text/plain; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
};
const port = Number(process.argv[2] ?? 8080);
createServer(async (request, response) => {
	const path = decodeURIComponent(
		new URL(request.url ?? "/", "http://x").pathname,
	);
	const file = normalize(
		join(dist, path.endsWith("/") ? `${path}index.html` : path),
	);
	if (!file.startsWith(dist)) {
		response.writeHead(403).end();
		return;
	}
	try {
		const body = await readFile(file);
		response.writeHead(200, {
			"Content-Type": types[extname(file)] ?? "application/octet-stream",
		});
		response.end(body);
	} catch {
		response.writeHead(404).end("not found");
	}
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/`));
