// The prices of OpenAI's and Google's voices, per character of text, for the
// reader's estimates (the other providers' come from OpenRouter's public
// list). Run by the website's daily build: node speech-prices.ts OUT.json
//
// A price that can't be read is left out, and the reader then says "unknown".
import { writeFile } from "node:fs/promises";

const LITELLM =
	"https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const GOOGLE = "https://cloud.google.com/text-to-speech/pricing";
/** Characters spoken in a second, as the reader reckons. */
const PER_SECOND = 14;

type Prices = Record<string, number>;

const get = async (url: string) => {
	const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
	if (!response.ok) {
		throw new Error(`${url}: ${response.status}`);
	}
	return response.text();
};
const sane = (x: number) => x > 1e-7 && x < 1e-3;
const round = (x: number) => Number(x.toPrecision(4));

function openai(json: string): Prices {
	const all = JSON.parse(json) as Record<string, Record<string, number>>;
	const out: Prices = {};
	for (const id of ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]) {
		const m = all[id] ?? {};
		const price =
			m["input_cost_per_character"] ??
			// charged by the text and the sound: about four characters to a token
			(m["input_cost_per_token"] ?? Number.NaN) / 4 +
				(m["output_cost_per_second"] ?? Number.NaN) / PER_SECOND;
		if (sane(price)) {
			out[id] = round(price);
		}
	}
	return out;
}

function google(page: string): Prices {
	const text = page
		.replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/\s+/g, " ");
	const out: Prices = {};
	const names = {
		"Chirp3-HD": "Chirp 3: HD",
		Neural2: "Neural2",
		Wavenet: "WaveNet",
		Standard: "Standard",
		Studio: "Studio",
	};
	for (const [id, name] of Object.entries(names)) {
		const found = new RegExp(
			`${name} voices \\(sku[^)]*\\)[^$]{0,80}US\\$([\\d.]+) per character`,
		).exec(text);
		if (found && sane(Number(found[1]))) {
			out[id] = round(Number(found[1]));
		}
	}
	return out;
}

const read = (url: string, parse: (text: string) => Prices) =>
	get(url)
		.then(parse)
		.catch((error: Error) => {
			console.warn(String(error.message));
			return {};
		});
const out = {
	updated: new Date().toISOString().slice(0, 10),
	openai: await read(LITELLM, openai),
	google: await read(GOOGLE, google),
};
await writeFile(process.argv[2] ?? "speech-prices.json", JSON.stringify(out));
console.log(JSON.stringify(out));
