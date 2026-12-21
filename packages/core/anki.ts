// Looked-up words as an Anki deck (.apkg): a zip with the collection, an
// SQLite database in Anki's long-standing format (schema 11, which every
// Anki imports), written here byte by byte so no SQLite library is needed:
// one note type, "Basic (bitextual)", with a Front and a Back.
//
// The database writer knows just enough of SQLite's file format: tables
// and indexes as B-trees of one or two levels (a leaf level and, when the
// rows don't fit in one page, an interior page above it), 64 KiB pages,
// no overflow pages (fields are shortened to keep each row well under a
// page).

import JSZip from "jszip";

export { ankiPackage, sqliteDatabase, wordCards };
export type { AnkiCard, SqliteTable, WordForCard };

/** One card: what's asked (HTML) and the answer (HTML). */
type AnkiCard = { front: string; back: string; tags?: string[] };

// ---------------------------------------------------------------- SQLite

type Value = number | string | null;

type SqliteTable = {
	name: string;
	/** The CREATE TABLE statement. */
	sql: string;
	/** Rows: the rowid, then the columns (null for an INTEGER PRIMARY KEY). */
	rows: Array<{ rowid: number; values: Value[] }>;
	indexes?: Array<{
		name: string;
		sql: string;
		/** The indexed columns' positions in the row. */
		columns: number[];
	}>;
};

const PAGE = 65536;
const encoder = new TextEncoder();

function varint(value: number): number[] {
	// SQLite's: big-endian groups of seven bits, the ninth byte all eight
	let v = BigInt(value);
	if (v < 0n) {
		v += 1n << 64n;
	}
	if (v > 0x00ffffffffffffffn) {
		const out: number[] = [Number(v & 0xffn)];
		v >>= 8n;
		for (let i = 0; i < 8; i += 1) {
			out.unshift(Number(v & 0x7fn) | 0x80);
			v >>= 7n;
		}
		return out;
	}
	const out: number[] = [Number(v & 0x7fn)];
	v >>= 7n;
	while (v > 0n) {
		out.unshift(Number(v & 0x7fn) | 0x80);
		v >>= 7n;
	}
	return out;
}

function intBytes(value: number): { type: number; bytes: number[] } {
	if (value === 0) {
		return { type: 8, bytes: [] };
	}
	if (value === 1) {
		return { type: 9, bytes: [] };
	}
	const sizes: Array<[number, number]> = [
		[1, 1],
		[2, 2],
		[3, 3],
		[4, 4],
		[5, 6],
		[6, 8],
	];
	for (const [type, size] of sizes) {
		const limit = 2 ** (8 * size - 1);
		if (size === 8 || (value >= -limit && value < limit)) {
			let v = BigInt(value);
			if (v < 0n) {
				v += 1n << BigInt(8 * size);
			}
			const bytes: number[] = [];
			for (let i = 0; i < size; i += 1) {
				bytes.unshift(Number(v & 0xffn));
				v >>= 8n;
			}
			return { type, bytes };
		}
	}
	throw new Error("unreachable");
}

/** A row as an SQLite record: its header of types, then the values. */
function record(values: Value[]): Uint8Array {
	const types: number[] = [];
	const bodies: number[][] = [];
	for (const value of values) {
		if (value == null) {
			types.push(0);
			bodies.push([]);
		} else if (typeof value === "number") {
			const { type, bytes } = intBytes(value);
			types.push(type);
			bodies.push(bytes);
		} else {
			const bytes = Array.from(encoder.encode(value));
			types.push(13 + 2 * bytes.length);
			bodies.push(bytes);
		}
	}
	const typeBytes = types.flatMap(varint);
	let headerSize = typeBytes.length + 1;
	if (varint(headerSize).length > 1) {
		headerSize = typeBytes.length + varint(typeBytes.length + 2).length;
	}
	return Uint8Array.from([
		...varint(headerSize),
		...typeBytes,
		...bodies.flat(),
	]);
}

type Cell = { bytes: Uint8Array; key: number; payload?: Uint8Array };

/** Pages of cells: each page's cell pointers after its header, the cells from the end. */
function page(
	kind: number,
	cells: Uint8Array[],
	rightChild: number | undefined,
	headerAt: number,
): Uint8Array {
	const out = new Uint8Array(PAGE);
	const view = new DataView(out.buffer);
	const interior = kind === 0x05 || kind === 0x02;
	const headerSize = interior ? 12 : 8;
	let end = PAGE;
	const pointers: number[] = [];
	for (const cell of cells) {
		end -= cell.length;
		out.set(cell, end);
		pointers.push(end);
	}
	out[headerAt] = kind;
	view.setUint16(headerAt + 3, cells.length);
	view.setUint16(headerAt + 5, end === PAGE ? 0 : end);
	if (interior) {
		view.setUint32(headerAt + 8, rightChild ?? 0);
	}
	pointers.forEach((pointer, i) => {
		view.setUint16(headerAt + headerSize + 2 * i, pointer);
	});
	return out;
}

/**
 * A B-tree from its cells in order: leaf pages filled in turn, and an
 * interior page above them when there are several. Table trees keep every
 * row in the leaves (the interior page holds the last rowid of each leaf);
 * index trees move one entry up between leaves. Returns the pages, the
 * root last.
 */
function btree(
	cells: Cell[],
	table: boolean,
	firstPage: number,
	headerAt: number,
): Uint8Array[] {
	const leafKind = table ? 0x0d : 0x0a;
	const room = (at: number) => PAGE - at - 8;
	const leaves: Cell[][] = [[]];
	const separators: Cell[] = [];
	let used = 0;
	for (let i = 0; i < cells.length; i += 1) {
		const cell = cells[i] as Cell;
		const size = cell.bytes.length + 2;
		const current = leaves[leaves.length - 1] as Cell[];
		if (used + size > room(0) - 16 && current.length > 0) {
			if (table) {
				leaves.push([cell]);
				used = size;
			} else if (i === cells.length - 1) {
				// the last entry can't go up (the last leaf would be empty):
				// the full leaf's last entry does, and this one starts a leaf
				separators.push(current.pop() as Cell);
				leaves.push([cell]);
				used = size;
			} else {
				// this entry goes up, between the full leaf and the next
				separators.push(cell);
				leaves.push([]);
				used = 0;
			}
			continue;
		}
		current.push(cell);
		used += size;
	}
	if (leaves.length === 1) {
		return [
			page(
				leafKind,
				(leaves[0] as Cell[]).map((c) => c.bytes),
				undefined,
				headerAt,
			),
		];
	}
	const pages = leaves.map((leaf) =>
		page(
			leafKind,
			leaf.map((c) => c.bytes),
			undefined,
			0,
		),
	);
	const interiorCells: Uint8Array[] = [];
	leaves.slice(0, -1).forEach((leaf, i) => {
		const child = firstPage + i;
		const head = [
			(child >>> 24) & 0xff,
			(child >>> 16) & 0xff,
			(child >>> 8) & 0xff,
			child & 0xff,
		];
		if (table) {
			const last = leaf[leaf.length - 1] as Cell;
			interiorCells.push(Uint8Array.from([...head, ...varint(last.key)]));
		} else {
			const separator = separators[i] as Cell;
			const payload = separator.payload as Uint8Array;
			interiorCells.push(
				Uint8Array.from([...head, ...varint(payload.length), ...payload]),
			);
		}
	});
	const used2 = interiorCells.reduce((sum, c) => sum + c.length + 2, 0);
	if (used2 > room(headerAt) - 16) {
		throw new Error("Too many rows for this small database writer.");
	}
	pages.push(
		page(
			table ? 0x05 : 0x02,
			interiorCells,
			firstPage + leaves.length - 1,
			headerAt,
		),
	);
	return pages;
}

function compareValues(a: Value[], b: Value[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
		const x = a[i] ?? null;
		const y = b[i] ?? null;
		if (x === y) {
			continue;
		}
		if (x == null) {
			return -1;
		}
		if (y == null) {
			return 1;
		}
		if (typeof x === "number" && typeof y === "number") {
			return x - y;
		}
		if (typeof x === "number") {
			return -1;
		}
		if (typeof y === "number") {
			return 1;
		}
		return x < y ? -1 : 1;
	}
	return 0;
}

/** An SQLite database file with these tables (and their indexes), rows given in any order. */
function sqliteDatabase(tables: SqliteTable[]): Uint8Array {
	// page 1 is the schema; each table's and index's pages follow it
	const pages: Uint8Array[] = [new Uint8Array(PAGE)];
	const schema: Value[][] = [];
	const place = (tree: Uint8Array[]) => {
		const first = pages.length + 1;
		pages.push(...tree);
		return { first, root: pages.length };
	};
	for (const table of tables) {
		const rows = [...table.rows].sort((a, b) => a.rowid - b.rowid);
		const cells: Cell[] = rows.map((row) => {
			const payload = record(row.values);
			if (payload.length > PAGE - 35 - 64) {
				throw new Error("A row is too long for this small database writer.");
			}
			return {
				bytes: Uint8Array.from([
					...varint(payload.length),
					...varint(row.rowid),
					...payload,
				]),
				key: row.rowid,
			};
		});
		const firstPage = pages.length + 1;
		const { root } = place(btree(cells, true, firstPage, 0));
		schema.push(["table", table.name, table.name, root, table.sql]);
		for (const index of table.indexes ?? []) {
			const entries = rows
				.map((row) => [
					...index.columns.map((c) => row.values[c] ?? null),
					row.rowid,
				])
				.sort(compareValues);
			const indexCells: Cell[] = entries.map((values) => {
				const payload = record(values);
				return {
					bytes: Uint8Array.from([...varint(payload.length), ...payload]),
					key: 0,
					payload,
				};
			});
			const start = pages.length + 1;
			const placed = place(btree(indexCells, false, start, 0));
			schema.push(["index", index.name, table.name, placed.root, index.sql]);
		}
	}
	// the schema table on page 1, after the file header
	const schemaCells = schema.map((values, i) => {
		const payload = record(values);
		return Uint8Array.from([
			...varint(payload.length),
			...varint(i + 1),
			...payload,
		]);
	});
	const first = page(0x0d, schemaCells, undefined, 100);
	const header = new Uint8Array(100);
	const view = new DataView(header.buffer);
	header.set(encoder.encode("SQLite format 3\0"), 0);
	view.setUint16(16, 1); // 65536
	header[18] = 1;
	header[19] = 1;
	header[21] = 64;
	header[22] = 32;
	header[23] = 32;
	view.setUint32(24, 1);
	view.setUint32(28, pages.length);
	view.setUint32(40, 1);
	view.setUint32(44, 4);
	view.setUint32(56, 1);
	view.setUint32(92, 1);
	view.setUint32(96, 3045000);
	first.set(header, 0);
	pages[0] = first;
	const out = new Uint8Array(PAGE * pages.length);
	pages.forEach((p, i) => {
		out.set(p, i * PAGE);
	});
	return out;
}

// ---------------------------------------------------------------- Anki

/** What the reader keeps of a word looked up (see reader-extras.ts). */
type WordForCard = {
	word: string;
	lang?: string;
	def?: string;
	tr?: string;
	ctx?: string;
	sentence?: string;
	pub?: string;
	book?: string;
	chapter?: string;
};

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/**
 * Looked-up words as cards: the word and its sentence (the word in bold)
 * on the front; the definition, translations and where it was read on the
 * back.
 */
function wordCards(words: readonly WordForCard[]): AnkiCard[] {
	return words.map((w) => {
		const word = escapeHtml(w.word);
		const sentence = escapeHtml(w.sentence ?? "");
		const pattern = new RegExp(
			word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
			"giu",
		);
		const bolded = word
			? sentence.replace(pattern, (m) => `<b>${m}</b>`)
			: sentence;
		const back = [
			w.def ? `<div>${escapeHtml(w.def)}</div>` : "",
			w.tr ? `<div>${escapeHtml(w.tr)}</div>` : "",
			w.ctx ? `<div class="muted">${escapeHtml(w.ctx)}</div>` : "",
			w.pub ? `<div class="muted"><i>${escapeHtml(w.pub)}</i></div>` : "",
			w.book || w.chapter
				? `<div class="muted">${escapeHtml([w.book, w.chapter].filter(Boolean).join(" · "))}</div>`
				: "",
		].join("");
		return {
			front: `<div>${word}</div>${bolded ? `<div class="sentence">${bolded}</div>` : ""}`,
			back: `<div class="back">${back}</div>`,
			tags: ["bitextual", w.lang ?? ""].filter(Boolean),
		};
	});
}

const SCHEMA = {
	col: "CREATE TABLE col (\n    id              integer primary key,\n    crt             integer not null,\n    mod             integer not null,\n    scm             integer not null,\n    ver             integer not null,\n    dty             integer not null,\n    usn             integer not null,\n    ls              integer not null,\n    conf            text not null,\n    models          text not null,\n    decks           text not null,\n    dconf           text not null,\n    tags            text not null\n)",
	notes:
		"CREATE TABLE notes (\n    id              integer primary key,\n    guid            text not null,\n    mid             integer not null,\n    mod             integer not null,\n    usn             integer not null,\n    tags            text not null,\n    flds            text not null,\n    sfld            integer not null,\n    csum            integer not null,\n    flags           integer not null,\n    data            text not null\n)",
	cards:
		"CREATE TABLE cards (\n    id              integer primary key,\n    nid             integer not null,\n    did             integer not null,\n    ord             integer not null,\n    mod             integer not null,\n    usn             integer not null,\n    type            integer not null,\n    queue           integer not null,\n    due             integer not null,\n    ivl             integer not null,\n    factor          integer not null,\n    reps            integer not null,\n    lapses          integer not null,\n    left            integer not null,\n    odue            integer not null,\n    odid            integer not null,\n    flags           integer not null,\n    data            text not null\n)",
	revlog:
		"CREATE TABLE revlog (\n    id              integer primary key,\n    cid             integer not null,\n    usn             integer not null,\n    ease            integer not null,\n    ivl             integer not null,\n    lastIvl         integer not null,\n    factor          integer not null,\n    time            integer not null,\n    type            integer not null\n)",
	graves:
		"CREATE TABLE graves (\n    usn             integer not null,\n    oid             integer not null,\n    type            integer not null\n)",
};

const CARD_CSS =
	".card { font-family: Georgia, serif; font-size: 22px; text-align: center; color: black; background-color: white; }\n.sentence { font-size: 18px; margin-top: 1em; }\n.back { font-size: 18px; text-align: left; }\n.muted { color: #777; font-size: 15px; }";

function stripHtml(html: string): string {
	return html
		.replace(/<[^>]*>/gu, "")
		.replace(/&nbsp;/gu, " ")
		.replace(/&lt;/gu, "<")
		.replace(/&gt;/gu, ">")
		.replace(/&quot;/gu, '"')
		.replace(/&amp;/gu, "&")
		.trim();
}

async function checksum(text: string): Promise<number> {
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-1", encoder.encode(text)),
	);
	return (
		((digest[0] ?? 0) * 2 ** 24 +
			((digest[1] ?? 0) << 16) +
			((digest[2] ?? 0) << 8) +
			(digest[3] ?? 0)) >>>
		0
	);
}

function guid(): string {
	const chars =
		"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~";
	let out = "";
	for (let i = 0; i < 10; i += 1) {
		out += chars[Math.floor(Math.random() * chars.length)];
	}
	return out;
}

/** The cards as an Anki package (.apkg) with one deck. */
async function ankiPackage(
	cards: AnkiCard[],
	options: { deck?: string } = {},
): Promise<Uint8Array> {
	const now = Date.now();
	const seconds = Math.floor(now / 1000);
	const deckId = now;
	const modelId = now + 1;
	const deckName = (options.deck || "bitextual words").replace(/\s+/gu, " ");
	const deck = (id: number, name: string) => ({
		id,
		name,
		desc: "",
		mod: seconds,
		usn: -1,
		collapsed: false,
		browserCollapsed: false,
		newToday: [0, 0],
		revToday: [0, 0],
		lrnToday: [0, 0],
		timeToday: [0, 0],
		dyn: 0,
		conf: 1,
		extendNew: 10,
		extendRev: 50,
	});
	const model = {
		id: modelId,
		name: "Basic (bitextual)",
		type: 0,
		mod: seconds,
		usn: -1,
		sortf: 0,
		did: deckId,
		tmpls: [
			{
				name: "Card 1",
				ord: 0,
				qfmt: "{{Front}}",
				afmt: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
				did: null,
				bqfmt: "",
				bafmt: "",
			},
		],
		flds: ["Front", "Back"].map((name, ord) => ({
			name,
			ord,
			sticky: false,
			rtl: false,
			font: "Arial",
			size: 20,
			media: [],
		})),
		css: CARD_CSS,
		latexPre:
			"\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n",
		latexPost: "\\end{document}",
		tags: [],
		vers: [],
		req: [[0, "all", [0]]],
	};
	const dconf = {
		"1": {
			id: 1,
			name: "Default",
			mod: 0,
			usn: 0,
			maxTaken: 60,
			autoplay: true,
			timer: 0,
			replayq: true,
			dyn: false,
			new: {
				bury: true,
				delays: [1, 10],
				initialFactor: 2500,
				ints: [1, 4, 7],
				order: 1,
				perDay: 20,
				separate: true,
			},
			lapse: {
				delays: [10],
				leechAction: 0,
				leechFails: 8,
				minInt: 1,
				mult: 0,
			},
			rev: {
				bury: true,
				ease4: 1.3,
				fuzz: 0.05,
				ivlFct: 1,
				maxIvl: 36500,
				minSpace: 1,
				perDay: 100,
			},
		},
	};
	const conf = {
		activeDecks: [1],
		curDeck: 1,
		newSpread: 0,
		collapseTime: 1200,
		timeLim: 0,
		estTimes: true,
		dueCounts: true,
		curModel: null,
		nextPos: cards.length + 1,
		sortType: "noteFld",
		sortBackwards: false,
		addToCur: true,
	};
	const notes: SqliteTable["rows"] = [];
	const cardRows: SqliteTable["rows"] = [];
	const limit = (text: string) =>
		text.length > 12000 ? `${text.slice(0, 12000)}…` : text;
	for (const [i, card] of cards.entries()) {
		const id = now + 10 + i;
		const front = limit(card.front);
		const back = limit(card.back);
		const sortField = stripHtml(front);
		const tags = (card.tags ?? ["bitextual"])
			.map((tag) => tag.replace(/\s+/gu, "_"))
			.filter(Boolean);
		notes.push({
			rowid: id,
			values: [
				null,
				guid(),
				modelId,
				seconds,
				-1,
				tags.length ? ` ${tags.join(" ")} ` : "",
				`${front}\u001f${back}`,
				sortField,
				await checksum(sortField),
				0,
				"",
			],
		});
		cardRows.push({
			rowid: id,
			values: [
				null,
				id,
				deckId,
				0,
				seconds,
				-1,
				0,
				0,
				i + 1,
				0,
				0,
				0,
				0,
				0,
				0,
				0,
				0,
				"",
			],
		});
	}
	const day = new Date();
	day.setHours(4, 0, 0, 0);
	const database = sqliteDatabase([
		{
			name: "col",
			sql: SCHEMA.col,
			rows: [
				{
					rowid: 1,
					values: [
						null,
						Math.floor(day.getTime() / 1000),
						now,
						now,
						11,
						0,
						0,
						0,
						JSON.stringify(conf),
						JSON.stringify({ [modelId]: model }),
						JSON.stringify({
							"1": deck(1, "Default"),
							[deckId]: deck(deckId, deckName),
						}),
						JSON.stringify(dconf),
						"{}",
					],
				},
			],
		},
		{
			name: "notes",
			sql: SCHEMA.notes,
			rows: notes,
			indexes: [
				{
					name: "ix_notes_usn",
					sql: "CREATE INDEX ix_notes_usn on notes (usn)",
					columns: [4],
				},
				{
					name: "ix_notes_csum",
					sql: "CREATE INDEX ix_notes_csum on notes (csum)",
					columns: [8],
				},
			],
		},
		{
			name: "cards",
			sql: SCHEMA.cards,
			rows: cardRows,
			indexes: [
				{
					name: "ix_cards_usn",
					sql: "CREATE INDEX ix_cards_usn on cards (usn)",
					columns: [5],
				},
				{
					name: "ix_cards_nid",
					sql: "CREATE INDEX ix_cards_nid on cards (nid)",
					columns: [1],
				},
				{
					name: "ix_cards_sched",
					sql: "CREATE INDEX ix_cards_sched on cards (did, queue, due)",
					columns: [2, 7, 8],
				},
			],
		},
		{
			name: "revlog",
			sql: SCHEMA.revlog,
			rows: [],
			indexes: [
				{
					name: "ix_revlog_usn",
					sql: "CREATE INDEX ix_revlog_usn on revlog (usn)",
					columns: [2],
				},
				{
					name: "ix_revlog_cid",
					sql: "CREATE INDEX ix_revlog_cid on revlog (cid)",
					columns: [1],
				},
			],
		},
		{ name: "graves", sql: SCHEMA.graves, rows: [] },
	]);
	const zip = new JSZip();
	zip.file("collection.anki2", database);
	zip.file("media", "{}");
	return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
