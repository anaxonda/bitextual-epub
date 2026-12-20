// Builds the website's example (static/examples/candide.html): Candide in
// French with its 1918 English translation, from Project Gutenberg, the
// French editor's notes and preface machine-translated (--fill-gaps passages).
//
//   node packages/web/tools/example.ts candide-fr.epub candide-en.epub [--env-file .env] [--cache FILE]
//
// candide-fr.epub: gutenberg.org/ebooks/4650, candide-en.epub: /ebooks/19942

import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReaderHtml } from "@bitextual/core/reader.ts";
import { go } from "../../cli/main.ts";

const [french, english, ...rest] = process.argv.slice(2);
if (!french || !english) {
	throw new Error(
		"usage: example.ts candide-fr.epub candide-en.epub [options]",
	);
}
const epub = await go([
	"--epub",
	french,
	english,
	"--fill-gaps",
	"passages",
	...rest,
]);
const html = await createReaderHtml(epub, {
	banner: {
		text: "This is an example. Make your own bilingual book in the web app →",
		href: "../",
	},
});
const out = join(
	dirname(fileURLToPath(import.meta.url)),
	"../static/examples/candide.html",
);
await writeFile(out, html);
console.error(`wrote ${out}`);
