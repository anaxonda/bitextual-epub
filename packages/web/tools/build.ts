// Builds the website into dist/: the page and its worker as bundles, the
// aligner's WebAssembly beside them, and index.html with a
// Content-Security-Policy that names exactly what the site may load. Also
// the browser bundle for other sites, dist/lib/bitextual.js, with its own
// copy of the WebAssembly and the word lists (lib/dictionaries/, which the
// site's worker uses too).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { READER_CSS, READER_SCRIPT } from "@bitextual/core/reader-assets.ts";
import { type BuildOptions, build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

const sha256 = (text: string) =>
	`'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

// The reader opened on the page (in a frame, from a blob: address) runs
// under this page's policy, so its inline script and style are allowed by
// their hashes and nothing else inline is.
const CSP = [
	"default-src 'none'",
	`script-src 'self' 'wasm-unsafe-eval' ${sha256(READER_SCRIPT)}`,
	`style-src 'self' ${sha256(READER_CSS)}`,
	"img-src 'self' data: blob:",
	"media-src blob:",
	"connect-src 'self' blob: https://huggingface.co https://*.huggingface.co https://*.hf.co https://openrouter.ai https://api.openai.com https://api.x.ai https://api.elevenlabs.io https://storage.googleapis.com https://texttospeech.googleapis.com https://*.wiktionary.org https://translate.googleapis.com http://localhost:* http://127.0.0.1:*",
	"worker-src 'self' blob:",
	"manifest-src 'self'",
	"frame-src blob:",
	"base-uri 'none'",
	"form-action 'none'",
	"object-src 'none'",
].join("; ");

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "lib", "dictionaries"), { recursive: true });

/** The commit built, for the bundle's `version` (the package's version outside git). */
function commit(): string {
	try {
		return execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return "0.1.0";
	}
}

const common: BuildOptions = {
	bundle: true,
	minify: true,
	sourcemap: true,
	format: "esm",
	target: "es2022",
	platform: "browser",
	// hunalign's Emscripten loader imports "module" only when run in Node
	external: ["module"],
	logLevel: "warning",
	legalComments: "linked",
};
await Promise.all([
	build({
		...common,
		entryPoints: [join(root, "src/main.ts")],
		outfile: join(dist, "main.js"),
	}),
	build({
		...common,
		entryPoints: [join(root, "src/worker.ts")],
		outfile: join(dist, "worker.js"),
	}),
	build({
		...common,
		entryPoints: [join(root, "src/lib.ts")],
		outfile: join(dist, "lib/bitextual.js"),
		define: {
			__BITEXTUAL_VERSION__: JSON.stringify(commit()),
			__READER_CSP__: JSON.stringify({
				scripts: [sha256(READER_SCRIPT)],
				styles: [sha256(READER_CSS)],
			}),
		},
	}),
]);

// The free voices' engine, by itself: the reader loads it when one is used.
// phonon-tts stays as it comes (its worker finds its WebAssembly beside it);
// left out: threads (they need headers GitHub Pages doesn't send) and WebGPU.
await build({
	...common,
	entryPoints: [join(root, "speech/speech.js")],
	outfile: join(dist, "lib/speech/speech.js"),
	external: ["./phonon/index.js"],
	sourcemap: false,
});
await build({
	...common,
	entryPoints: [join(root, "speech/voices-worker.js")],
	outfile: join(dist, "lib/speech/voices-worker.js"),
	external: ["module", "fs", "path", "crypto"],
	sourcemap: false,
});
const engine = (name: string) =>
	dirname(fileURLToPath(import.meta.resolve(name)));
await cp(
	join(engine("onnxruntime-web/wasm"), "ort-wasm-simd-threaded.wasm"),
	join(dist, "lib/speech/ort.wasm"),
);
await cp(
	join(engine("espeak-ng"), "espeak-ng.wasm"),
	join(dist, "lib/speech/espeak-ng.wasm"),
);
await cp(
	join(engine("espeak-ng"), "../LICENSE"),
	join(dist, "lib/speech/espeak-ng.LICENSE.txt"),
);
await cp(
	fileURLToPath(import.meta.resolve("wasm-media-encoders/wasm/mp3")),
	join(dist, "lib/speech/mp3.wasm"),
);
await cp(join(root, "speech/samples"), join(dist, "lib/speech/samples"), {
	recursive: true,
});
const phonon = dirname(fileURLToPath(import.meta.resolve("phonon-tts")));
await cp(phonon, join(dist, "lib/speech/phonon"), {
	recursive: true,
	filter: (path) => !/wasm-threads|\.d\.ts$|README|package\.json$/.test(path),
});

const html = await readFile(join(root, "src/index.html"), "utf8");
await writeFile(join(dist, "index.html"), html.replace("__CSP__", CSP));
await cp(join(root, "src/style.css"), join(dist, "style.css"));
await cp(join(root, "static"), dist, { recursive: true });
const wasm = fileURLToPath(
	import.meta.resolve("@bitextual/hunalign/hunalign.wasm"),
);
await cp(wasm, join(dist, "hunalign.wasm"));
await cp(wasm, join(dist, "lib/hunalign.wasm"));
await cp(
	dirname(
		fileURLToPath(
			import.meta.resolve("@bitextual/core/dictionaries/eng-spa.dic"),
		),
	),
	join(dist, "lib/dictionaries"),
	{ recursive: true },
);
// The service worker: the site's own files kept for offline use, as one
// version named by their contents. Word lists and the examples are kept
// once fetched.
const precache = [
	"index.html",
	"main.js",
	"worker.js",
	"style.css",
	"hunalign.wasm",
	"favicon.svg",
	"manifest.webmanifest",
	"icon-192.png",
	"icon-512.png",
	"apple-touch-icon.png",
];
const version = createHash("sha256");
for (const file of precache) {
	version.update(await readFile(join(dist, file)));
}
await writeFile(
	join(dist, "sw.js"),
	(await readFile(join(root, "src/sw.js"), "utf8"))
		.replace("__VERSION__", version.digest("hex").slice(0, 16))
		.replace("__FILES__", JSON.stringify(["./", ...precache])),
);
// GitHub Pages: serve files as they are
await writeFile(join(dist, ".nojekyll"), "");
const size = (await stat(join(dist, "lib/bitextual.js"))).size;
console.log(`built ${dist} (lib/bitextual.js: ${Math.round(size / 1024)} KB)`);
