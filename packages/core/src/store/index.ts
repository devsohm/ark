export { sqliteBackend, type Backend } from "./backend.ts";
export type { ArchiveManifest, ArchivePart } from "./archive.ts";
export type { Columns, PutRowOf, RowOf } from "./columns.ts";
export { defineColumns, type ColumnSet, type ColumnSetOptions } from "./column-set.ts";
export {
	eq,
	ne,
	lt,
	lte,
	gt,
	gte,
	inArray,
	isNull,
	prefix,
	and,
	or,
	not,
	compile,
	exists,
	existsNode,
	type Match,
	type WhereNode,
	add,
	sub,
	max,
	min,
	concat,
	replacePrefix,
	coalesce,
	when,
	type ColumnRef,
	type Condition,
	type Expression,
	type SetOf,
} from "./expression.ts";
export {
	json,
	type JsonColumnOptions,
	type JsonColumnSchema,
} from "./json-column.ts";
export { encodeJsonl, decodeJsonl } from "./jsonl.ts";
export { openStore, type Store, type StoreOptions } from "./store.ts";
export { importStore } from "./import.ts";
export type { Outbox, OutboxCommit } from "./outbox.ts";
export { query, type Query, type ColumnRefs } from "./query.ts";
export {
	defineTable,
	type KeyOf,
	type TableDefinition,
	type TableOptions,
} from "./table.ts";
export {
	evolveTable,
	type TableEditor,
	type TableTailEditor,
	type AddedColumn,
	type PatchOf,
	type EvolveOptions,
} from "./table-evolve.ts";
export type { Page, PageOptions, Table, TableOf } from "./table-handle.ts";
export { compareText } from "./text.ts";
export { host, type HostColumnSchema } from "./host-column.ts";
export {
	exportHostData,
	readHostArchive,
	type HostArchive,
	type HostDataCounts,
	type HostImportOptions,
} from "./host-data.ts";
export type { StoreWrite } from "./writes.ts";

export {
	StoreOwnerTables,
	OwnerTable,
	type DecodedRow,
} from "./adapter.ts";
export { applyBatch } from "./apply-batch.ts";
export type { Claimant } from "./claims.ts";
export {
	findDocument,
	findDocumentEntry,
	listDocuments,
	listDocumentEntries,
	loadContent,
	loadDocument,
	readDocument,
	readDocumentEntry,
	insertDocument,
	retireRecord,
	writeContent,
	type DocumentAddress,
	type DocumentContent,
	type DocumentEntry,
	type DocumentHistory,
	type DocumentPoint,
	type DocumentRecord,
	type DocumentScope,
	type OwnedDocumentEntry,
	type StoredDocument,
} from "./engine.ts";
export type { EncodedRow } from "./rows.ts";
export type { Order } from "./sql.ts";
export type { StagedWrite, Step } from "./step.ts";
export type { ObjectsStore, SeriesCommit, SeriesResult } from "./store.ts";

export { int, str, unknown } from "../contracts/schema.ts";
