// Kitten, Piper and eSpeak voices, off the page's own thread. eSpeak NG turns
// text into sounds for the other two (and speaks by itself); onnxruntime runs
// the models. One message in, one out, in order.

import ESpeakNg from "espeak-ng";
import JSZip from "jszip";
import * as ort from "onnxruntime-web/wasm";

const CACHE = "bitextual-voices-v1";
let espeakModule;
let espeakUrl;
let voice;

/** A file kept in the browser once fetched; progress as it comes. */
async function kept(url, onProgress) {
	const cache = url.startsWith("http")
		? await self.caches?.open(CACHE).catch(() => undefined)
		: undefined;
	const had = await cache?.match(url);
	if (had) {
		return new Uint8Array(await had.arrayBuffer());
	}
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`The voice's site answered with an error (${response.status}).`);
	}
	const total = Number(response.headers.get("content-length")) || 0;
	const chunks = [];
	let loaded = 0;
	for (const reader = response.body.getReader(); ; ) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		chunks.push(value);
		loaded += value.length;
		// a compressed file's length is not what arrives
		onProgress?.({ file: url, loaded, total: Math.max(total, loaded) });
	}
	const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
	await cache?.put(url, new Response(bytes)).catch(() => {});
	return bytes;
}

/** Runs eSpeak NG once; its output file. */
async function espeak(args, text, out, options) {
	espeakModule ??= await WebAssembly.compile(await kept(espeakUrl));
	const errors = [];
	const run = await ESpeakNg({
		arguments: ["-b", "1", ...args, "-f", "in.txt"],
		preRun: [(m) => m.FS.writeFile("in.txt", text)],
		print() {},
		printErr: (line) => errors.push(line),
		instantiateWasm(imports, done) {
			WebAssembly.instantiate(espeakModule, imports).then((instance) =>
				done(instance, espeakModule),
			);
			return {};
		},
	});
	try {
		return run.FS.readFile(out, options);
	} catch {
		throw new Error(`eSpeak couldn't read this (${errors[0] ?? "no reason given"}).`);
	}
}

/** The sounds of a text, its marks kept: "bɔ̃ʒˈuʁ, ləmˈɔ̃d." */
async function sounds(text, language, tie) {
	const parts = text
		.split(/([,;:.!?…—()"“”«»]+(?=\s|$|["”»)])|(?<=^|\s)["“«(]+)/u)
		.map((part, i) => ({ mark: i % 2 === 1, text: part.trim() }));
	const said = parts.filter((p) => !p.mark && /[\p{L}\p{N}]/u.test(p.text));
	if (!said.length) {
		return "";
	}
	const args = ["-q", "--ipa", ...(tie ? ["--tie=^"] : []), "-v", language];
	const ipa = async (t) =>
		(await espeak([...args, "--phonout=out"], t, "out", { encoding: "utf8" }))
			.replace(/\([a-z-]+\)/g, "")
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);
	// one run for all of them, when it gives a line for each
	let lines = await ipa(said.map((p) => p.text).join("\n\n"));
	if (lines.length !== said.length) {
		lines = [];
		for (const p of said) {
			lines.push((await ipa(p.text)).join(" "));
		}
	}
	let out = "";
	let k = 0;
	for (const p of parts) {
		if (p.mark) {
			out = /^["“«(]/.test(p.text)
				? `${out}${p.text}`
				: `${out.trimEnd()}${p.text} `;
		} else if (said.includes(p)) {
			out += `${lines[k++]} `;
		}
	}
	return out.replace(/ +(?=[,;:.!?…)”])/g, "").trim();
}

// ---- Kitten TTS 2 (its frontend's rules: misaki's EspeakG2P and, for English, EspeakFallback)
const TIED = [
	["a^ɪ", "I"], ["a^ʊ", "W"], ["d^z", "ʣ"], ["d^ʒ", "ʤ"], ["e^ɪ", "A"],
	["o^ʊ", "O"], ["s^s", "S"], ["t^s", "ʦ"], ["t^ʃ", "ʧ"], ["ɔ^ɪ", "Y"],
	["ə^ʊ", "Q"],
];
const ENGLISH = [
	["ʔˌn\u0329", "ʔn"], ["ʔn\u0329", "ʔn"], ["a^ɪ", "I"], ["a^ʊ", "W"],
	["d^ʒ", "ʤ"], ["e^ɪ", "A"], ["t^ʃ", "ʧ"], ["ɔ^ɪ", "Y"], ["ə^l", "ᵊl"],
	["ʲo", "jo"], ["ʲə", "jə"], ["e", "A"], ["ʲ", ""], ["ɚ", "əɹ"], ["r", "ɹ"],
	["x", "k"], ["ç", "k"], ["ɐ", "ə"], ["ɬ", "l"], ["\u0303", ""],
];
function kittenSounds(ipa, lang) {
	let out = ipa;
	for (const [from, to] of lang === "en" ? ENGLISH : TIED) {
		out = out.replaceAll(from, to);
	}
	if (lang !== "en") {
		out = out.replace(/[\^-]/g, "");
		return lang === "hi" ? out.replace(/r\.(?=[^\s.,?!;:…])/g, "ɽ") : out;
	}
	return out
		.replace(/(\S)\u0329/g, "ᵊ$1")
		.replaceAll("o^ʊ", "O")
		.replaceAll("ɜːɹ", "ɜɹ")
		.replaceAll("ɜː", "ɜɹ")
		.replaceAll("ɪə", "iə")
		.replaceAll("ː", "")
		.replaceAll("o", "ɔ")
		.replaceAll("ɾ", "T")
		.replaceAll("ʔ", "t")
		.replace(/[\^-]/g, "");
}

/** One voice's style vectors from a NumPy .npz: float32 [n, 256]. */
async function styles(npz, name) {
	const file = (await JSZip.loadAsync(npz)).file(`${name}.npy`);
	if (!file) {
		throw new Error("This voice isn't in the file.");
	}
	const bytes = await file.async("uint8array");
	const header = 10 + (bytes[8] | (bytes[9] << 8));
	if (!new TextDecoder().decode(bytes.subarray(10, header)).includes("<f4")) {
		throw new Error("This voice file has an unexpected format.");
	}
	return new Float32Array(bytes.slice(header).buffer);
}

const longs = (ids) =>
	new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]);

async function kitten({ model, voices, vocab, name, lang, language }, progress) {
	const ids = JSON.parse(new TextDecoder().decode(await kept(vocab, progress)));
	const style = await styles(await kept(voices, progress), name);
	const session = await ort.InferenceSession.create(await kept(model, progress), {
		executionProviders: ["wasm"],
	});
	const say = async (ipa) => {
		const input = [0, ...[...ipa].flatMap((c) => ids[c] ?? []), 10, 0];
		const row = Math.min(input.length - 1, style.length / 256 - 1) * 256;
		const out = await session.run({
			input_ids: longs(input),
			style: new ort.Tensor("float32", style.slice(row, row + 256), [1, 256]),
			speed: new ort.Tensor("float32", new Float32Array([1]), [1]),
		});
		return out.waveform.data;
	};
	return {
		rate: 24000,
		release: () => session.release(),
		speak: async (text) =>
			joined(
				await each(
					cut(kittenSounds(await sounds(text, language, true), lang), 400),
					say,
				),
				24000,
			),
	};
}

async function piper({ model, config }, progress) {
	const c = JSON.parse(new TextDecoder().decode(await kept(config, progress)));
	if ((c.phoneme_type ?? "espeak") !== "espeak") {
		throw new Error(
			`This Piper voice needs its own pronunciation rules (${c.phoneme_type}), which aren't supported.`,
		);
	}
	const session = await ort.InferenceSession.create(await kept(model, progress), {
		executionProviders: ["wasm"],
	});
	const map = c.phoneme_id_map;
	const { noise_scale = 0.667, length_scale = 1, noise_w = 0.8 } = c.inference ?? {};
	const rate = c.audio.sample_rate;
	const say = async (ipa) => {
		const input = [...map["^"], ...map._];
		for (const sound of ipa.normalize("NFD")) {
			if (map[sound]) {
				input.push(...map[sound], ...map._);
			}
		}
		input.push(...map.$);
		const out = await session.run({
			input: longs(input),
			input_lengths: new ort.Tensor("int64", new BigInt64Array([BigInt(input.length)]), [1]),
			scales: new ort.Tensor("float32", new Float32Array([noise_scale, length_scale, noise_w]), [3]),
			...(c.num_speakers > 1
				? { sid: new ort.Tensor("int64", new BigInt64Array([0n]), [1]) }
				: {}),
		});
		return out[session.outputNames[0]].data;
	};
	return {
		rate,
		release: () => session.release(),
		speak: async (text) =>
			joined(await each(cut(await sounds(text, c.espeak.voice), 400), say), rate),
	};
}

const each = async (list, work) => {
	const out = [];
	for (const item of list) {
		out.push(await work(item));
	}
	return out;
};
/** Sounds in pieces a model can take, cut after a mark, else at a space. */
function cut(ipa, most) {
	const out = [];
	let rest = ipa;
	while (rest.length > most) {
		const head = rest.slice(0, most);
		const at = Math.max(
			head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "),
		);
		const comma = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
		const end = at > most / 3 ? at + 1 : comma > most / 3 ? comma + 1 : head.lastIndexOf(" ") > 0 ? head.lastIndexOf(" ") : most;
		out.push(rest.slice(0, end).trim());
		rest = rest.slice(end).trim();
	}
	return [...out, rest].filter(Boolean);
}
function joined(parts, rate) {
	const gap = Math.round(rate * 0.15);
	const out = new Float32Array(
		parts.reduce((n, p) => n + p.length + gap, 0),
	);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length + gap;
	}
	return out;
}

function espeakVoice(name) {
	return {
		rate: 22050,
		release() {},
		async speak(text) {
			const wav = await espeak(["-v", name, "-w", "o.wav"], text, "o.wav", {});
			const samples = new Int16Array(wav.slice(44, wav.length - (wav.length % 2)).buffer);
			return Float32Array.from(samples, (s) => s / 32768);
		},
	};
}

let line = Promise.resolve();
self.onmessage = ({ data }) => {
	line = line.then(async () => {
		const { id, type } = data;
		try {
			if (type === "load") {
				const progress = (p) => self.postMessage({ id, progress: p });
				espeakUrl = data.espeakUrl;
				ort.env.wasm.numThreads = 1;
				await kept(espeakUrl, progress);
				if (data.kind === "espeak") {
					voice = espeakVoice(data.source.name);
				} else {
					ort.env.wasm.wasmBinary = await kept(data.ortUrl, progress);
					voice = await (data.kind === "kitten" ? kitten : piper)(data.source, progress);
				}
				self.postMessage({ id, done: { rate: voice.rate } });
			} else if (!data.cancelled) {
				const pcm = await voice.speak(data.text);
				self.postMessage({ id, done: { pcm } }, [pcm.buffer]);
			}
		} catch (error) {
			self.postMessage({ id, error: error?.message ?? String(error) });
		}
	});
};
