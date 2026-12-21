import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import JSZip from "jszip";
import { ankiPackage, sqliteDatabase } from "./anki.ts";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

async function open(bytes: Uint8Array) {
	const dir = await mkdtemp(join(tmpdir(), "bt-anki-"));
	const path = join(dir, "db.sqlite");
	await writeFile(path, bytes);
	const db = new DatabaseSync(path, { readOnly: true });
	return {
		db,
		done: async () => {
			db.close();
			await rm(dir, { recursive: true, force: true });
		},
	};
}

test("the database writer: SQLite reads it back, indexes and all", async () => {
	const rows = Array.from({ length: 3000 }, (_, i) => ({
		rowid: i * 7 + 1,
		values: [null, `word ${i} ${"x".repeat(i % 400)}`, (i * 7919) % 1000, -1],
	}));
	const bytes = sqliteDatabase([
		{
			name: "t",
			sql: "CREATE TABLE t (id integer primary key, w text not null, n integer not null, u integer not null)",
			rows,
			indexes: [
				{ name: "ix_t_n", sql: "CREATE INDEX ix_t_n on t (n)", columns: [2] },
				{ name: "ix_t_u", sql: "CREATE INDEX ix_t_u on t (u)", columns: [3] },
			],
		},
		{ name: "e", sql: "CREATE TABLE e (a integer not null)", rows: [] },
	]);
	const { db, done } = await open(bytes);
	try {
		assert.deepEqual(plain(db.prepare("PRAGMA integrity_check").all()), [
			{ integrity_check: "ok" },
		]);
		assert.equal(
			(db.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n,
			3000,
		);
		assert.deepEqual(
			plain(db.prepare("SELECT w FROM t WHERE id = 7001").get()),
			{
				w: `word 1000 ${"x".repeat(1000 % 400)}`,
			},
		);
		assert.equal(
			(
				db
					.prepare("SELECT count(*) AS n FROM t INDEXED BY ix_t_n WHERE n = 0")
					.get() as {
					n: number;
				}
			).n,
			rows.filter((r) => r.values[2] === 0).length,
		);
	} finally {
		await done();
	}
});

test("an Anki package: the collection with a deck, a note type and the cards", async () => {
	const apkg = await ankiPackage(
		[
			{
				front: "<b>bonheur</b><br>Le <b>bonheur</b> est ici.",
				back: "happiness",
			},
			{ front: "chemin", back: "path, way" },
		],
		{ deck: "Candide" },
	);
	const zip = await JSZip.loadAsync(apkg);
	assert.equal(await zip.file("media")?.async("text"), "{}");
	const collection = await zip.file("collection.anki2")?.async("uint8array");
	assert.ok(collection);
	const { db, done } = await open(collection);
	try {
		assert.deepEqual(plain(db.prepare("PRAGMA integrity_check").all()), [
			{ integrity_check: "ok" },
		]);
		const col = db.prepare("SELECT ver, models, decks FROM col").get() as {
			ver: number;
			models: string;
			decks: string;
		};
		assert.equal(col.ver, 11);
		const models = Object.values(JSON.parse(col.models)) as {
			name: string;
			flds: { name: string }[];
		}[];
		assert.deepEqual(
			models[0]?.flds.map((f) => f.name),
			["Front", "Back"],
		);
		assert.ok(
			(Object.values(JSON.parse(col.decks)) as { name: string }[]).some(
				(d) => d.name === "Candide",
			),
		);
		const notes = db
			.prepare("SELECT flds, sfld, csum FROM notes ORDER BY id")
			.all() as {
			flds: string;
			sfld: string;
			csum: number;
		}[];
		assert.equal(notes.length, 2);
		assert.equal(
			notes[0]?.flds,
			"<b>bonheur</b><br>Le <b>bonheur</b> est ici.\u001fhappiness",
		);
		assert.equal(notes[1]?.sfld, "chemin");
		assert.ok((notes[0]?.csum ?? 0) > 0);
		const cards = db.prepare("SELECT nid, ord, type, queue FROM cards").all();
		assert.equal(cards.length, 2);
	} finally {
		await done();
	}
});
