// The reader's free voices: made on this device by phonon-tts (Gradium's
// engine, MIT/Apache-2.0), which also runs Kyutai's Pocket TTS. Loaded by the
// reader only when a downloaded voice is used; the voice's own files come from
// Hugging Face, and the engine keeps them in the browser.

import { createEncoder } from "wasm-media-encoders";
import { clearCache, PhononTTS } from "./phonon/index.js";
import PIPER from "./piper.json";

export { clearAll as clearCache, encode, filesOf, load, size, voicesFor };

const HF = "https://huggingface.co";
// Kyutai's models in 8 bits, and Kyutai's own tokenizers and voices: CC BY 4.0
const WEIGHTS = `${HF}/touwer/pocket-tts-q8/resolve/42cb8563acadab458c176cce2dd65e7e41d2519b/languages`;
const KYUTAI = `${HF}/kyutai/pocket-tts-without-voice-cloning/resolve/0fc18535ef60b43603130f82832a2b6dbbe6b04b/languages`;
/** Per language: the model's folder, and the voice recorded in that language. */
const POCKET = {
	en: ["english_2026-04", "alba"],
	fr: ["french", "estelle"],
	de: ["german", "juergen"],
	es: ["spanish", "lola"],
	it: ["italian", "giovanni"],
	pt: ["portuguese", "rafael"],
	nl: ["dutch", "daan"],
};
const POCKET_VOICES = [
	"alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles", "cosette",
	"daan", "eponine", "estelle", "eve", "fantine", "george", "giovanni", "jane",
	"javert", "jean", "juergen", "lola", "marius", "mary", "michael", "paul",
	"peter_yearsley", "rafael", "stuart_bell", "vera",
];

/** Pocket TTS's shape, as the engine wants it (from Kyutai's config/french.yaml; the seven are alike). */
const pocketConfig = (lang) => ({
	languages: [lang],
	flow_lm: {
		d_model: 1024, num_heads: 16, num_layers: 6, dim_feedforward: 4096,
		max_period: 10000, n_bins: 4000, lut_dim: 1024, flow_dim: 512,
		flow_depth: 6, ldim: 32,
	},
	mimi: {
		channels: 1, sample_rate: 24000, frame_rate: 12.5, dimension: 512,
		quantizer_dimension: 32, quantizer_output_dimension: 512, n_filters: 64,
		n_residual_layers: 1, ratios: [6, 5, 4], kernel_size: 7,
		last_kernel_size: 3, residual_kernel_size: 3, dilation_base: 2,
		compress: 2, transformer_d_model: 512, transformer_num_heads: 8,
		transformer_num_layers: 2, transformer_layer_scale: 0.01,
		transformer_context: 250, transformer_max_period: 10000,
		transformer_dim_feedforward: 2048,
	},
	temp: 0.7,
	lsd_decode_steps: 1,
	eos_threshold: -4,
});

// Kitten TTS 2 nano (KittenML, Apache-2.0): one small model per language
const KITTEN_AT = `${HF}/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d`;
const KITTEN = {
	en: "Eleanor Martha Serena Iris Grace Edith Otis Vincent Max Danny",
	de: "Anna Mia Lukas Paul",
	es: "Sofia Elena Pablo Mateo",
	it: "Francesca Alessandro Giorgio Davide",
	pt: "Juliana Larissa Gustavo Caio",
	ru: "Olga Tatiana Sergei Alexei",
	hi: "Priya Ananya Arjun Vikram",
	fr: "Juliette Gabriel Nicolas",
};
// Piper voices (rhasspy/piper-voices; each has its own licence, in its MODEL_CARD)
const PIPER_AT = `${HF}/rhasspy/piper-voices/resolve/97f2183611472245675bc257b5849a85ad0e853e`;
/** eSpeak NG's names where they aren't the language's own code. */
const ESPEAK = { en: "en-us", fr: "fr-fr", zh: "cmn", no: "nb", pt: "pt-br" };
const ESPEAK_ALL =
	"af am an ar as az ba be bg bn bs ca cs cy da de el en eo es et eu fa fi fr ga gd gn gu hak haw he hi hr ht hu hy ia id io is it ja ka kk kl kn ko kok ku ky la lb lfn lt lv mi mk ml mr ms mt my nb nci ne nl no nog om or pa pap pl ps pt py qu quc ro ru sd shn si sk sl smj sq sr sv sw ta te th ti tk tn tr tt ug uk ur uz vi yue zh".split(" ");
/** What Kitten, Piper and eSpeak need once: eSpeak alone, or with the model runner (MB, compressed). */
const ESPEAK_MB = 9;
const RUNNER_MB = 4;

/** A few seconds of a voice, made beforehand with these same voices. */
const sample = (lang, kind, name) =>
	new URL(`./samples/${lang}-${kind}-${name}.mp3`, import.meta.url).href;

const title = (name) =>
	name
		.replace(/[_-]+/g, " ")
		.replace(/(^| )\p{Ll}/gu, (c) => c.toUpperCase());

/**
 * The voices for a language, best first: { group, about, voices: [{ id, name, mb }] }.
 * The same `have` means the same download: another voice of it needs little or nothing more.
 */
function voicesFor(lang) {
	const out = [];
	if (POCKET[lang]) {
		const own = POCKET[lang][1];
		const voice = (name) => ({
			id: `pocket:${name}`, name: title(name), sample: sample(lang, "pocket", name), mb: 140, have: `pocket:${lang}`,
		});
		out.push({ group: "Pocket: the most natural", voices: [voice(own)] });
		out.push({
			group: "Pocket: recorded in other languages",
			voices: POCKET_VOICES.filter((v) => v !== own).map(voice),
		});
	}
	if (KITTEN[lang]) {
		out.push({
			group: "Kitten: small",
			voices: KITTEN[lang].split(" ").map((name) => ({
				id: `kitten:${name.toLowerCase()}`,
				sample: sample(lang, "kitten", name.toLowerCase()), name,
				mb: 20 + ESPEAK_MB + RUNNER_MB, have: `kitten:${lang}`,
			})),
		});
	}
	if (PIPER[lang]) {
		out.push({
			group: "Piper",
			voices: PIPER[lang].map(([path, mb]) => {
				const [, region, name, quality] = path.split("/");
				return {
					id: `piper:${path}`,
					sample: `${PIPER_AT}/${path.slice(0, path.lastIndexOf("/"))}/samples/speaker_0.mp3`,
					name: `${title(name)} (${region.split("_")[1]}, ${quality.replace("_", " ")})`,
					mb: mb + ESPEAK_MB + RUNNER_MB, have: `piper:${path}`,
				};
			}),
		});
	}
	if (ESPEAK_ALL.includes(lang)) {
		out.push({
			group: "eSpeak: robotic, but tiny and fast",
			voices: [{ id: "espeak:",
					sample: KITTEN[lang] || POCKET[lang] ? sample(lang, "espeak", "0") : undefined, name: "eSpeak", mb: ESPEAK_MB, have: "espeak" }],
		});
	}
	return out;
}

async function clearAll() {
	await clearCache();
	await globalThis.caches?.delete("bitextual-voices-v1");
}

/** Bytes the downloaded voices take here (the engine's cache and ours). */
async function size() {
	let n = 0;
	for (const name of (await globalThis.caches?.keys()) ?? []) {
		if (!/phonon|bitextual-voices/i.test(name)) {
			continue;
		}
		const cache = await caches.open(name);
		for (const request of await cache.keys()) {
			const kept = await cache.match(request);
			n += Number(kept?.headers.get("content-length")) || (await kept?.blob())?.size || 0;
		}
	}
	return n;
}

/** Plain sound (16-bit mono, an ArrayBuffer) as an MP3. */
async function encode(buffer, rate) {
	const pcm16 = new Int16Array(buffer, 0, buffer.byteLength >> 1);
	const pcm = await at24k(Float32Array.from(pcm16, (x) => x / 32768), rate);
	return mp3Of(await createEncoder("audio/mpeg", here("./mp3.wasm")), pcm);
}

function mp3Of(encoder, pcm) {
	encoder.configure({ sampleRate: 24000, channels: 1, bitrate: 64 });
	const parts = [encoder.encode([pcm]).slice(), encoder.finalize().slice()];
	const out = new Uint8Array(parts[0].length + parts[1].length);
	out.set(parts[0]);
	out.set(parts[1], parts[0].length);
	return out;
}

const here = (path) => new URL(path, import.meta.url).href;
/**
 * A worker's address. It may only start from the page's own site, and one
 * started from a blob: also keeps the page's service worker, so it loads
 * offline; an extension allows only its own files, as they are.
 */
const starter = (path) =>
	/^https?:/.test(import.meta.url)
		? URL.createObjectURL(
				new Blob([`import ${JSON.stringify(here(path))};`], {
					type: "text/javascript",
				}),
			)
		: here(path);

/** Kitten, Piper or eSpeak in its worker: { rate, synth(text, signal), dispose }. */
async function small(kind, source, onProgress) {
	const url = starter("./voices-worker.js");
	const worker = new Worker(url, { type: "module" });
	const waiting = new Map();
	let next = 0;
	const failed = (message) => {
		for (const w of waiting.values()) {
			w.no(new Error(message));
		}
		waiting.clear();
	};
	worker.onerror = (event) =>
		failed(event.message || "The voice engine didn't start.");
	worker.onmessage = ({ data }) => {
		const w = waiting.get(data.id);
		if (data.progress) {
			onProgress?.(data.progress);
		} else if (w) {
			waiting.delete(data.id);
			data.error ? w.no(new Error(data.error)) : w.ok(data.done);
		}
	};
	const ask = (message) =>
		new Promise((ok, no) => {
			const id = ++next;
			waiting.set(id, { ok, no });
			worker.postMessage({ ...message, id });
		});
	const dispose = () => {
		worker.terminate();
		URL.revokeObjectURL(url);
		failed("Stopped");
	};
	try {
		const { rate } = await ask({
			type: "load", kind, source,
			espeakUrl: here("./espeak-ng.wasm"),
			ortUrl: here("./ort.wasm"),
		});
		// one at a time, so that a stopped one still waiting is never made
		let line = Promise.resolve();
		return {
			rate,
			dispose,
			synth(text, signal) {
				const made = line.then(() => {
					signal?.throwIfAborted();
					return ask({ type: "speak", text }).then((done) => done.pcm);
				});
				line = made.catch(() => {});
				return made;
			},
		};
	} catch (error) {
		dispose();
		throw error;
	}
}

/** To 24 kHz, so that voices can follow one another in one MP3. */
async function at24k(pcm, rate) {
	if (rate === 24000 || !pcm.length) {
		return pcm;
	}
	const context = new OfflineAudioContext(1, Math.ceil((pcm.length * 24000) / rate), 24000);
	const buffer = context.createBuffer(1, pcm.length, rate);
	buffer.copyToChannel(pcm, 0);
	const node = context.createBufferSource();
	node.buffer = buffer;
	node.connect(context.destination);
	node.start();
	return (await context.startRendering()).getChannelData(0);
}

/** Voices pad each sentence with up to a second of silence: a natural gap is left. */
function trimmed(pcm, rate = 24000) {
	const loud = (x) => x > 0.01 || x < -0.01;
	let from = 0;
	let to = pcm.length;
	while (from < to && !loud(pcm[from])) {
		from++;
	}
	while (to > from && !loud(pcm[to - 1])) {
		to--;
	}
	return from === to
		? pcm
		: pcm.subarray(
				Math.max(0, from - Math.round(rate * 0.04)),
				Math.min(pcm.length, to + Math.round(rate * 0.22)),
			);
}

/** Marks Pocket never saw in training are left out, as Kyutai's own code does. */
const plainMarks = (text) =>
	text
		.replace(/["“”„«»()[\]]/g, "")
		.replace(/[’‘]/g, "'")
		.replace(/\s*[;:–—]\s*/g, ", ")
		.replace(/,\s*(?=[,.!?…])/g, "")
		.replace(/\s+/g, " ")
		.trim();

/**
 * Which of someone's own files is which, by name and then by content; or what
 * is missing. files: File or Blob with a name.
 */
async function filesOf(files) {
	const out = { voices: {} };
	for (const file of files) {
		const name = file.name.toLowerCase();
		if (name.endsWith(".gguf")) {
			out.weights = { q8: file };
		} else if (name.endsWith(".onnx")) {
			out.onnx = file;
		} else if (name.endsWith(".safetensors")) {
			// a voice is a few megabytes at most, a model tens or hundreds
			if (file.size > 40e6) {
				out.weights ??= { f32: file };
			} else {
				out.voices[file.name.replace(/\.safetensors$/i, "")] = file;
			}
		} else if (name.endsWith(".json")) {
			const json = JSON.parse(await file.text());
			if (json.phoneme_id_map) {
				out.piper = file;
			} else if (json.flow_lm) {
				out.config = file;
			} else if (json.model?.vocab || json.model?.type) {
				out.tokenizer = file;
			}
		}
	}
	if (out.onnx || out.piper) {
		return {
			...out,
			missing: [
				!out.onnx && "the voice (.onnx)",
				!out.piper && "its settings (.onnx.json)",
			].filter(Boolean),
		};
	}
	const missing = [
		!out.weights && "the model (model.q8.gguf)",
		!out.config && "config.json",
		!out.tokenizer && "tokenizer.json",
	].filter(Boolean);
	return { ...out, missing };
}

/**
 * A voice ready to speak. source: { voice } an id from voicesFor,
 * { repo: "owner/name" } on Hugging Face (with { onnx } for a Piper voice in
 * it), or { files } from filesOf.
 * mp3(text, { signal }) resolves to an MP3 (24 kHz, mono, 64 kbit/s).
 */
async function load({ lang, source, onProgress }) {
	const urls = [];
	const url = (blob) => {
		urls.push(URL.createObjectURL(blob));
		return urls.at(-1);
	};
	const encoder = await createEncoder("audio/mpeg", here("./mp3.wasm"));
	const speaker = (synth, dispose) => ({
		async mp3(text, { signal, rate } = {}) {
			const pcm = await synth(text, signal, rate);
			if (signal?.aborted) {
				throw new DOMException("Stopped", "AbortError");
			}
			return mp3Of(encoder, trimmed(pcm));
		},
		dispose() {
			dispose();
			for (const each of urls) {
				URL.revokeObjectURL(each);
			}
		},
	});
	const cut = source.voice?.indexOf(":") ?? -1;
	const kind = source.voice?.slice(0, cut);
	const name = source.voice?.slice(cut + 1);
	const spoken = ESPEAK[lang] ?? lang;
	const light =
		kind === "espeak"
			? ["espeak", { name: spoken }]
			: kind === "kitten"
				? ["kitten", {
						model: `${KITTEN_AT}/kitten_tts_2_nano_${lang}.onnx`,
						voices: `${KITTEN_AT}/voices_${lang}.npz`,
						vocab: `${KITTEN_AT}/vocab.json`,
						name, lang, language: spoken,
					}]
				: kind === "piper"
					? ["piper", {
							model: `${PIPER_AT}/${name}.onnx`,
							config: `${PIPER_AT}/${name}.onnx.json`,
						}]
					: source.onnx
						? ["piper", {
								model: `${HF}/${source.repo}/resolve/main/${source.onnx}`,
								config: `${HF}/${source.repo}/resolve/main/${source.onnx}.json`,
							}]
						: source.files?.onnx
							? ["piper", { model: url(source.files.onnx), config: url(source.files.piper) }]
							: undefined;
	if (light) {
		const it = await small(...light, onProgress);
		return pair(
		speaker,
		kind || "own",
			it,
			light[0] !== "espeak" && (() => small(...light)),
			200,
			async (one, text, signal) => at24k(await one.synth(text, signal), one.rate),
		);
	}
	let model;
	let voice;
	if (kind === "pocket") {
		const [folder] = POCKET[lang];
		voice = name;
		model = {
			weights: { q8: `${WEIGHTS}/${folder}/model.q8.gguf` },
			tokenizer: `${KYUTAI}/${folder}/tokenizer.json`,
			config: url(
				new Blob([JSON.stringify(pocketConfig(lang))], {
					type: "application/json",
				}),
			),
			voices: { [voice]: `${KYUTAI}/${folder}/embeddings/${voice}.safetensors` },
			defaultVoice: voice,
		};
	} else if (source.repo) {
		model = `hf://${source.repo}`;
	} else {
		const { weights, tokenizer, config, voices } = source.files;
		model = {
			weights: Object.fromEntries(
				Object.entries(weights).map(([k, v]) => [k, url(v)]),
			),
			tokenizer: url(tokenizer),
			config: url(config),
			voices: Object.fromEntries(
				Object.entries(voices).map(([k, v]) => [k, url(v)]),
			),
		};
	}
	const workerUrl = starter("./phonon/worker.js");
	urls.push(workerUrl);
	const start = (progress) =>
		PhononTTS.load({
			lang,
			model,
			onProgress: progress,
			quant: source.files && !source.files.weights.q8 ? "f32" : "q8",
			workerUrl,
		});
	return pair(
		speaker,
		kind || "own",
		await start(onProgress),
		() => start(),
		400,
		(tts, text, signal) =>
			tts.synth(kind === "pocket" ? plainMarks(text) : text, {
				...(voice ? { voice } : {}),
				...(signal ? { signal } : {}),
			}),
	);
}

/**
 * How many workers may make speech at once, `mb` of memory each. Asked for
 * in the settings ("low", "max") or, by default, a core left for the rest.
 * Browsers count threads, about two to a core, and give memory in GB at most
 * 8, or not at all (Firefox, Safari: taken as 8, and as 2 on a phone).
 */
function most(mb) {
	const use = globalThis.localStorage?.getItem("bitextual-reader:speech:cores");
	if (use === "low") {
		return 1;
	}
	const touch = navigator.maxTouchPoints > 1;
	const cores = Math.floor((navigator.hardwareConcurrency || 2) / 2);
	const memory = navigator.deviceMemory ?? (touch ? 2 : 8);
	const room = Math.floor((memory * 1000 * (use === "max" ? 0.2 : 0.1)) / mb);
	return Math.max(1, Math.min(use === "max" ? cores : cores - 1, room, 4));
}

/**
 * An engine, and more of them while they can't stay well ahead of what's
 * heard. No browser tells how busy or how hot a device is, so what counts is
 * measured: seconds of speech made in a second, sentence by sentence, against
 * the speed it's played at (`rate`). The others are let go when idle.
 */
function pair(speaker, name, first, another, mb, synth, idle = 60_000) {
	const key = `bitextual-reader:speech:speed:${name}`;
	const crew = [{ it: first, busy: 0 }];
	let speed = Number(globalThis.localStorage?.getItem(key)) || 0;
	// what all of them make together, timed while two or more are at work
	let all = Number(globalThis.localStorage?.getItem(`${key}:all`)) || 0;
	let since = 0;
	let made = 0;
	let gone = false;
	let coming = false;
	let rest;
	// kept for next time, and for the reader, which starts the sound accordingly
	const note = () => {
		if (!speed) {
			return;
		}
		try {
			globalThis.localStorage?.setItem(key, speed.toFixed(2));
			globalThis.localStorage?.setItem(`${key}:all`, (all || speed).toFixed(2));
		} catch {}
	};
	const measure = (speech, took) => {
		// a short sentence is mostly starting up: only a very slow one tells
		const now = speech / took;
		if (speech >= 2 || now < 1) {
			speed = speed ? speed * 0.6 + now * 0.4 : now;
			note();
		}
	};
	const staff = (rate) => {
		const max = globalThis.localStorage?.getItem("bitextual-reader:speech:cores") === "max";
		if (
			another && !gone && !coming && speed && crew.length < most(mb) &&
			(max || speed * crew.length < rate * 2)
		) {
			coming = true;
			another().then(
				(it) => {
					coming = false;
					if (gone) {
						it.dispose();
					} else {
						crew.push({ it, busy: 0 });
						note();
						staff(rate);
					}
				},
				// no room after all: not tried again
				() => {},
			);
		}
	};
	return speaker(
		async (text, signal, rate = 1) => {
			clearTimeout(rest);
			const one = crew.reduce((a, b) => (b.busy < a.busy ? b : a));
			// timed only when nothing else waits for the same engine
			const alone = !one.busy++;
			const busy = crew.filter((x) => x.busy).length;
			if (busy < 2) {
				since = 0;
			} else if (!since) {
				since = performance.now();
				made = 0;
			}
			const from = performance.now();
			try {
				const pcm = await synth(one.it, text, signal);
				if (alone) {
					measure(pcm.length / 24000, (performance.now() - from) / 1000);
				}
				made += pcm.length / 24000;
				const span = (performance.now() - since) / 1000;
				if (since && span > 8) {
					all = all ? all * 0.5 + (made / span) * 0.5 : made / span;
					since = performance.now();
					made = 0;
					note();
				}
				return pcm;
			} finally {
				one.busy--;
				staff(rate);
				clearTimeout(rest);
				rest = setTimeout(() => {
					if (crew.length > 1 && crew.every((x) => !x.busy)) {
						since = 0;
						for (const { it } of crew.splice(1)) {
							it.dispose();
						}
						note();
					}
				}, idle);
			}
		},
		() => {
			gone = true;
			clearTimeout(rest);
			for (const { it } of crew) {
				it.dispose();
			}
		},
	);
}
