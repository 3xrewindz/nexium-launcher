import { randomUUID } from "node:crypto";
import { query } from "./pool";

/**
 * A small, explicit PostgreSQL-backed document store.
 *
 * The Fortnite game services in this backend were written against MongoDB
 * documents. This module keeps that document shape in `game_documents`
 * (JSONB) and implements only the query surface the game code actually uses:
 * equality, $in/$nin/$ne/$exists/$regex/$lt/$lte/$gt/$gte, top-level $or,
 * and $set/$push/$inc/$unset/$setOnInsert updates with upserts.
 *
 * Anything outside that surface throws instead of silently returning wrong
 * data, so a future model change fails loudly.
 */

export type Filter = Record<string, any>;
export type SortSpec = Record<string, 1 | -1>;

export interface QueryOptions {
  select?: string | string[];
  sort?: SortSpec;
  limit?: number;
  skip?: number;
  lean?: boolean;
}

const OPERATORS = new Set([
  "$in",
  "$nin",
  "$ne",
  "$exists",
  "$regex",
  "$lt",
  "$lte",
  "$gt",
  "$gte",
]);

function pathArray(path: string): string[] {
  return path.split(".");
}

function param(params: unknown[], value: unknown): string {
  params.push(value);
  return `$${params.length}`;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value as object);
  return keys.length > 0 && keys.every((key) => key.startsWith("$"));
}

function jsonValue(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  return JSON.stringify(value === undefined ? null : value);
}

function compileComparison(path: string, value: unknown, params: unknown[]): string {
  const pathParam = param(params, pathArray(path));

  if (value === null) {
    return `(data #> ${pathParam}::text[] IS NULL OR data #> ${pathParam}::text[] = 'null'::jsonb)`;
  }

  if (value instanceof Date || typeof value !== "object" || Array.isArray(value)) {
    return `data #> ${pathParam}::text[] = ${param(params, jsonValue(value))}::jsonb`;
  }

  return `data #> ${pathParam}::text[] = ${param(params, jsonValue(value))}::jsonb`;
}

function compileOperator(path: string, operator: string, value: unknown, params: unknown[]): string {
  const pathParam = param(params, pathArray(path));

  switch (operator) {
    case "$in": {
      const list = Array.isArray(value) ? value : [value];
      return `data #> ${pathParam}::text[] IN (SELECT jsonb_array_elements(${param(
        params,
        JSON.stringify(list)
      )}::jsonb))`;
    }
    case "$nin": {
      const list = Array.isArray(value) ? value : [value];
      return `data #> ${pathParam}::text[] NOT IN (SELECT jsonb_array_elements(${param(
        params,
        JSON.stringify(list)
      )}::jsonb))`;
    }
    case "$ne":
      return `(data #> ${pathParam}::text[] IS NULL OR data #> ${pathParam}::text[] <> ${param(
        params,
        jsonValue(value)
      )}::jsonb)`;
    case "$exists":
      return value ? `data #> ${pathParam}::text[] IS NOT NULL` : `data #> ${pathParam}::text[] IS NULL`;
    case "$regex":
      return `data #>> ${pathParam}::text[] ~ ${param(params, String(value))}`;
    case "$lt":
    case "$lte":
    case "$gt":
    case "$gte": {
      const sqlOperator = { $lt: "<", $lte: "<=", $gt: ">", $gte: ">=" }[operator]!;
      if (typeof value === "number") {
        return `NULLIF(data #>> ${pathParam}::text[], '')::numeric ${sqlOperator} ${param(
          params,
          value
        )}::numeric`;
      }
      return `data #>> ${pathParam}::text[] ${sqlOperator} ${param(params, String(value))}`;
    }
    default:
      throw new Error(`Unsupported query operator ${operator}`);
  }
}

export function compileFilter(filter: Filter | undefined, params: unknown[]): string {
  if (!filter || Object.keys(filter).length === 0) return "TRUE";

  const clauses: string[] = [];

  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;

    if (key === "$or") {
      if (!Array.isArray(value) || value.length === 0) throw new Error("$or requires a non-empty array");
      const parts = value.map((clause) => `(${compileFilter(clause as Filter, params)})`);
      clauses.push(`(${parts.join(" OR ")})`);
      continue;
    }

    if (key === "$and") {
      if (!Array.isArray(value) || value.length === 0) throw new Error("$and requires a non-empty array");
      const parts = value.map((clause) => `(${compileFilter(clause as Filter, params)})`);
      clauses.push(`(${parts.join(" AND ")})`);
      continue;
    }

    if (key.startsWith("$")) {
      throw new Error(`Unsupported top-level operator ${key}`);
    }

    if (isOperatorObject(value)) {
      for (const [operator, operatorValue] of Object.entries(value)) {
        if (operator === "$ifNull") {
          throw new Error(
            `$ifNull comparison on "${key}" is not supported by the PostgreSQL document store; use a range filter instead`
          );
        }
        if (!OPERATORS.has(operator)) {
          throw new Error(`Unsupported query operator ${operator} on "${key}"`);
        }
        clauses.push(compileOperator(key, operator, operatorValue, params));
      }
      continue;
    }

    clauses.push(compileComparison(key, value, params));
  }

  return clauses.length ? clauses.join(" AND ") : "TRUE";
}

function applyUpdateExpr(expression: string, update: Record<string, any>, params: unknown[]): string {
  let sql = expression;

  for (const [key, value] of Object.entries(update.$set ?? {})) {
    const pathParam = param(params, pathArray(key));
    sql = `jsonb_set(${sql}, ${pathParam}::text[], ${param(params, jsonValue(value))}::jsonb, true)`;
  }

  for (const [key, value] of Object.entries(update.$setOnInsert ?? {})) {
    const pathParam = param(params, pathArray(key));
    const exists = `(data #> ${pathParam}::text[] IS NOT NULL)`;
    sql = `CASE WHEN ${exists} THEN ${sql} ELSE jsonb_set(${sql}, ${pathParam}::text[], ${param(
      params,
      jsonValue(value)
    )}::jsonb, true) END`;
  }

  for (const [key, value] of Object.entries(update.$inc ?? {})) {
    const pathParam = param(params, pathArray(key));
    sql = `jsonb_set(${sql}, ${pathParam}::text[], to_jsonb(COALESCE((data #>> ${pathParam}::text[])::numeric, 0) + ${param(
      params,
      Number(value)
    )}::numeric), true)`;
  }

  for (const [key, value] of Object.entries(update.$push ?? {})) {
    const pathParam = param(params, pathArray(key));
    const elements =
      value && typeof value === "object" && !Array.isArray(value) && "$each" in (value as object)
        ? (value as { $each: unknown[] }).$each
        : [value];
    sql = `jsonb_set(${sql}, ${pathParam}::text[], COALESCE(data #> ${pathParam}::text[], '[]'::jsonb) || ${param(
      params,
      JSON.stringify(elements)
    )}::jsonb, true)`;
  }

  for (const [key, value] of Object.entries(update.$addToSet ?? {})) {
    const pathParam = param(params, pathArray(key));
    const wrapped = JSON.stringify([value]);
    sql = `jsonb_set(${sql}, ${pathParam}::text[], CASE WHEN COALESCE(data #> ${pathParam}::text[], '[]'::jsonb) @> ${param(
      params,
      wrapped
    )}::jsonb THEN COALESCE(data #> ${pathParam}::text[], '[]'::jsonb) ELSE COALESCE(data #> ${pathParam}::text[], '[]'::jsonb) || ${param(
      params,
      wrapped
    )}::jsonb END, true)`;
  }

  for (const key of Object.keys(update.$unset ?? {})) {
    const pathParam = param(params, pathArray(key));
    sql = `${sql} #- ${pathParam}::text[]`;
  }

  const known = new Set(["$set", "$setOnInsert", "$inc", "$push", "$addToSet", "$unset"]);
  for (const key of Object.keys(update)) {
    if (!known.has(key)) throw new Error(`Unsupported update operator ${key}`);
  }

  return sql;
}

function setPath(target: Record<string, any>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (typeof cursor[part] !== "object" || cursor[part] === null) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[parts[parts.length - 1]] = value;
}

function buildUpsertDocument(filter: Filter, update: Record<string, any>): Record<string, any> {
  const document: Record<string, any> = {};

  for (const [key, value] of Object.entries(filter ?? {})) {
    if (key.startsWith("$") || isOperatorObject(value)) continue;
    setPath(document, key, value);
  }

  for (const source of [update.$setOnInsert, update.$set]) {
    for (const [key, value] of Object.entries(source ?? {})) setPath(document, key, value);
  }

  for (const [key, value] of Object.entries(update.$inc ?? {})) {
    setPath(document, key, Number(value));
  }

  for (const [key, value] of Object.entries(update.$push ?? {})) {
    const elements =
      value && typeof value === "object" && !Array.isArray(value) && "$each" in (value as object)
        ? (value as { $each: unknown[] }).$each
        : [value];
    setPath(document, key, elements);
  }

  return document;
}

export function documentId(document: Record<string, any>): string {
  return String(
    document._id ??
      document.accountId ??
      document.sessionId ??
      document.exchange_code ??
      randomUUID()
  );
}

export class DocumentQuery implements PromiseLike<any> {
  private options: QueryOptions = {};

  constructor(
    private readonly collection: string,
    private readonly kind: "find" | "findOne" | "update" | "delete" | "count",
    private readonly filter: Filter,
    private readonly update?: Record<string, any>,
    private readonly upsert = false,
    private readonly model?: typeof DocumentModel
  ) {}

  select(fields: string | string[]): this {
    this.options.select = fields;
    return this;
  }

  sort(spec: SortSpec): this {
    this.options.sort = spec;
    return this;
  }

  limit(value: number): this {
    this.options.limit = value;
    return this;
  }

  skip(value: number): this {
    this.options.skip = value;
    return this;
  }

  lean(): this {
    this.options.lean = true;
    return this;
  }

  /** No-op retained for compatibility with the original Mongo-backed helpers. */
  cacheQuery(): this {
    return this;
  }

  exec(): Promise<any> {
    return this.run();
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }

  private async run(): Promise<any> {
    // $1 is always the collection, so the filter/update placeholder numbers
    // must be compiled after it is reserved.
    const params: unknown[] = [this.collection];
    const where = compileFilter(this.filter, params);

    switch (this.kind) {
      case "find":
      case "findOne": {
        const clauses = [`collection = $1`, where];
        const sqlParams = [...params];
        let sql = `SELECT data FROM game_documents WHERE ${clauses.join(" AND ")}`;

        if (this.options.sort && Object.keys(this.options.sort).length > 0) {
          const order = Object.entries(this.options.sort)
            .map(([key, direction]) => {
              const pathParam = param(sqlParams, pathArray(key));
              return `data #>> ${pathParam}::text[] ${direction === -1 ? "DESC" : "ASC"} NULLS LAST`;
            })
            .join(", ");
          sql += ` ORDER BY ${order}`;
        }

        const limit = this.kind === "findOne" ? 1 : this.options.limit;
        if (limit !== undefined) sql += ` LIMIT ${Number(limit)}`;
        if (this.options.skip) sql += ` OFFSET ${Number(this.options.skip)}`;

        const result = await query(sql, sqlParams);
        // Hydrate into model instances so game code can call document methods
        // such as `doc.updateOne(...).cacheQuery()` exactly as it did on Mongoose.
        const rows = result.rows.map((row) => {
          const projected = this.project(row.data);
          return this.model ? this.model.hydrate(projected) : projected;
        });

        return this.kind === "findOne" ? rows[0] ?? null : rows;
      }

      case "count": {
        const result = await query(
          `SELECT count(*)::int AS count FROM game_documents WHERE collection = $1 AND ${where}`,
          params
        );
        return result.rows[0]?.count ?? 0;
      }

      case "delete": {
        const result = await query(
          `DELETE FROM game_documents WHERE collection = $1 AND ${where}`,
          params
        );
        return { acknowledged: true, deletedCount: result.rowCount ?? 0 };
      }

      case "update": {
        if (!this.update) throw new Error("update() requires an update document");
        const updateParams = [...params];
        const expression = applyUpdateExpr("data", this.update, updateParams);
        const sqlParams = [...updateParams];
        const setUpdated = `jsonb_set(${expression}, '{_updatedAt}', to_jsonb(${param(
          sqlParams,
          new Date().toISOString()
        )}::text), true)`;

        const result = await query(
          `UPDATE game_documents SET data = ${setUpdated}, updated_at = now()
           WHERE collection = $1 AND ${where}`,
          sqlParams
        );

        if ((result.rowCount ?? 0) === 0 && this.upsert) {
          const built = buildUpsertDocument(this.filter, this.update);
          built._updatedAt = new Date().toISOString();
          const id = documentId(built);
          await query(
            `INSERT INTO game_documents (collection, id, data)
             VALUES ($1, $2, $3::jsonb)
             ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
            [this.collection, id, JSON.stringify(built)]
          );
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }

        return {
          acknowledged: true,
          matchedCount: result.rowCount ?? 0,
          modifiedCount: result.rowCount ?? 0,
          upsertedCount: 0,
        };
      }

      default:
        throw new Error(`Unsupported query kind ${this.kind}`);
    }
  }

  private project(data: Record<string, any>): any {
    if (!this.options.select) return data;

    const fields = Array.isArray(this.options.select)
      ? this.options.select
      : String(this.options.select).split(/\s+/).filter(Boolean);

    const projected: Record<string, any> = {};
    for (const field of fields) {
      if (field in data) projected[field] = data[field];
    }
    return projected;
  }
}

export interface WriteResult {
  acknowledged: boolean;
  matchedCount?: number;
  modifiedCount?: number;
  upsertedCount?: number;
  deletedCount?: number;
}

export class DocumentModel {
  static collection = "";

  [key: string]: any;

  static hydrate<T extends typeof DocumentModel>(this: T, data: Record<string, any> | null | undefined): any {
    if (!data) return data ?? null;
    return Object.assign(new this(), data);
  }

  static find(filter: Filter = {}): DocumentQuery {
    return new DocumentQuery(this.collection, "find", filter, undefined, false, this);
  }

  static findOne(filter: Filter = {}): DocumentQuery {
    return new DocumentQuery(this.collection, "findOne", filter, undefined, false, this);
  }

  static countDocuments(filter: Filter = {}): DocumentQuery {
    return new DocumentQuery(this.collection, "count", filter);
  }

  static updateOne(filter: Filter, update: Record<string, any>, options?: { upsert?: boolean }): DocumentQuery {
    return new DocumentQuery(this.collection, "update", filter, update, Boolean(options?.upsert));
  }

  static deleteOne(filter: Filter): DocumentQuery {
    return new DocumentQuery(this.collection, "delete", filter);
  }

  static deleteMany(filter: Filter): DocumentQuery {
    return new DocumentQuery(this.collection, "delete", filter);
  }

  static async create(document: Record<string, any>): Promise<any> {
    const instance = new this(document);
    await instance.save();
    return instance;
  }

  static async insertMany(documents: Record<string, any>[]): Promise<any[]> {
    return Promise.all(documents.map((document) => this.create(document)));
  }

  static async bulkWrite(operations: Array<Record<string, any>>): Promise<{
    ok: number;
    insertedCount: number;
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
  }> {
    let insertedCount = 0;
    let matchedCount = 0;
    let modifiedCount = 0;
    let upsertedCount = 0;

    for (const operation of operations) {
      if (operation.updateOne) {
        const { filter, update, upsert } = operation.updateOne;
        const result = await this.updateOne(filter, update, { upsert }).exec();
        matchedCount += result.matchedCount ?? 0;
        modifiedCount += result.modifiedCount ?? 0;
        upsertedCount += result.upsertedCount ?? 0;
      } else if (operation.insertOne) {
        await this.create(operation.insertOne.document);
        insertedCount += 1;
      } else if (operation.deleteOne) {
        await this.deleteOne(operation.deleteOne.filter).exec();
      } else {
        throw new Error("Unsupported bulkWrite operation");
      }
    }

    return { ok: 1, insertedCount, matchedCount, modifiedCount, upsertedCount };
  }

  constructor(document: Record<string, any> = {}) {
    Object.assign(this, document);
  }

  get _collection(): string {
    return (this.constructor as typeof DocumentModel).collection;
  }

  /**
   * Mongoose-compatible document update used by the MCP profile operations.
   * Supports both updateOne(update) and updateOne(filter, update).
   */
  updateOne(filterOrUpdate: Filter, maybeUpdate?: Record<string, any>): DocumentQuery {
    const model = this.constructor as typeof DocumentModel;
    if (maybeUpdate === undefined) {
      const filter = this._id ? { _id: this._id } : { accountId: this.accountId };
      return model.updateOne(filter, filterOrUpdate);
    }
    return model.updateOne(filterOrUpdate, maybeUpdate);
  }

  toObject(): Record<string, any> {
    const plain: Record<string, any> = {};
    for (const [key, value] of Object.entries(this)) {
      if (key.startsWith("_") && key !== "_id") continue;
      plain[key] = value;
    }
    return plain;
  }

  async save(): Promise<this> {
    const collection = this._collection;
    if (!collection) throw new Error("Document model has no collection");

    const document = this.toObject();
    if (!document._id) document._id = documentId(document);
    this._id = document._id;
    document._updatedAt = new Date().toISOString();

    await query(
      `INSERT INTO game_documents (collection, id, data)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [collection, String(document._id), JSON.stringify(document)]
    );

    return this;
  }
}

export default DocumentModel;
