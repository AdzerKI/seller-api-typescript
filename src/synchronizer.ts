import type { SellerCatalogSyncResultDto } from './api/types.gen.ts';
import { ApiError } from './api-error.ts';
import { ItemFailure, type CatalogSource, type Item } from './catalog.ts';
import { ItemBuilder } from './item-builder.ts';
import { REMARKS, type ItemRemarks, type ItemState, type ItemStore } from './item-store.ts';
import type { SellerApiClient } from './seller-api-client.ts';
import { SyncReport } from './sync-report.ts';

const NOT_FOUND = 404;

export interface SyncOptions {
  readonly only?: string;
  readonly full?: boolean;
}

function moved(previous: ItemState | undefined, advertisementId: string | null): previous is ItemState {
  return (
    previous !== undefined &&
    previous.advertisementId !== null &&
    advertisementId !== null &&
    previous.advertisementId !== advertisementId
  );
}

function remarksOf(result: SellerCatalogSyncResultDto): ItemRemarks | null {
  const remarks = REMARKS.flatMap((name) => (result[name] === undefined ? [] : [[name, result[name]] as const]));
  return remarks.length === 0 ? null : (Object.fromEntries(remarks) as ItemRemarks);
}

export class Synchronizer {
  readonly #client: SellerApiClient;
  readonly #store: ItemStore;
  readonly #batch: number;
  readonly #builder = new ItemBuilder();

  constructor(client: SellerApiClient, store: ItemStore, batch: number) {
    this.#client = client;
    this.#store = store;
    this.#batch = Math.max(1, batch);
  }

  async run(
    catalogs: Readonly<Record<string, CatalogSource>>,
    { only, full = false }: SyncOptions = {},
  ): Promise<SyncReport> {
    if (only !== undefined && !Object.hasOwn(catalogs, only)) throw new RangeError(only);
    const report = new SyncReport();
    for (const [name, catalog] of Object.entries(catalogs)) {
      if (only === undefined || only === name) await this.#catalog(name, catalog, full, report);
    }
    return report;
  }

  async #catalog(name: string, catalog: CatalogSource, full: boolean, report: SyncReport) {
    const registered = await this.#store.load(name);
    const known = new Map(registered);
    const mapping = catalog.mapping();
    const seen = new Set<string>();
    let pending: Item[] = [];
    for await (const record of catalog.records()) {
      const item = this.#builder.build(record, mapping);
      seen.add(item.key);
      if (item.failure !== undefined) {
        await this.#failed(name, item, known, report, item.failure);
        continue;
      }
      const state = known.get(item.key);
      if (!full && state !== undefined && state.error === null && state.fingerprint === item.fingerprint) {
        report.skipped++;
        continue;
      }
      pending.push(item);
      if (pending.length >= this.#batch) {
        await this.#send(name, pending, known, report);
        pending = [];
      }
    }
    if (pending.length > 0) await this.#send(name, pending, known, report);

    const states = [...known.values()];
    await this.#release(
      name,
      registered,
      states.filter((state) => seen.has(state.key)),
      states.filter((state) => !seen.has(state.key)),
      report,
    );
  }

  // OTO-CLI-0009, OTO-CLI-0175
  async #release(
    catalog: string,
    registered: ReadonlyMap<string, ItemState>,
    kept: readonly ItemState[],
    gone: readonly ItemState[],
    report: SyncReport,
  ) {
    const replaced = kept.flatMap((state) => {
      const previous = registered.get(state.key);
      return moved(previous, state.advertisementId) ? [{ previous, state }] : [];
    });
    const held = new Set(kept.flatMap(({ advertisementId }) => advertisementId ?? []));
    const released = new Set(
      [...replaced.map(({ previous }) => previous), ...gone].flatMap(({ advertisementId }) => advertisementId ?? []),
    );
    for (const id of released) {
      if (!held.has(id)) await this.#archive(id);
    }
    for (const { state } of replaced) await this.#store.save(catalog, state);
    if (gone.length === 0) return;
    await this.#store.delete(
      catalog,
      gone.map((state) => state.key),
    );
    report.archived += gone.filter(({ advertisementId }) => advertisementId === null || !held.has(advertisementId)).length;
  }

  async #send(catalog: string, items: Item[], known: Map<string, ItemState>, report: SyncReport) {
    const { organizationId, publish = true } = this.#client.config;
    let results: SellerCatalogSyncResultDto[];
    try {
      ({ results } = await this.#client.advertisement.syncCatalog({
        body: {
          items: items.map((item) => item.payload),
          publish,
          ...(organizationId === undefined ? {} : { organizationId }),
        },
      }));
    } catch (failure) {
      if (!(failure instanceof ApiError) || !failure.invalid) throw failure;
      if (items.length > 1) {
        for (const item of items) await this.#send(catalog, [item], known, report);
        return;
      }
      const { title, errors, details } = failure.problem;
      await this.#failed(
        catalog,
        items[0] as Item,
        known,
        report,
        new ItemFailure(title ?? String(failure.status), { ...errors, ...details }, failure.reason),
      );
      return;
    }
    for (const [index, result] of results.entries()) {
      await this.#applied(catalog, items[index] as Item, result, known, report);
    }
  }

  async #applied(
    catalog: string,
    item: Item,
    result: SellerCatalogSyncResultDto,
    known: Map<string, ItemState>,
    report: SyncReport,
  ) {
    const state = known.get(item.key);
    const advertisementId = result.advertisementId ?? null;
    const previous = state?.advertisementId ?? null;
    const error = result.error ?? null;
    const details = error === null ? null : (result.errorDetails ?? null);
    const errorText = error === null ? null : (result.errorText ?? null);
    const current: ItemState = {
      key: item.key,
      sku: item.sku,
      advertisementId: advertisementId ?? previous,
      fingerprint: item.fingerprint,
      error,
      errorDetails: details,
      syncedAt: error === null ? new Date() : (state?.syncedAt ?? null),
      errorText,
      remarks: error === null ? remarksOf(result) : (state?.remarks ?? null),
    };
    // OTO-CLI-0175
    if (moved(state, advertisementId)) known.set(item.key, current);
    else await this.#save(catalog, known, current);
    if (result.packageGitSource !== undefined) report.gitSource(catalog, item.sku, result.packageGitSource);
    if (result.unknownAttributes !== undefined) report.unknown(catalog, item.sku, result.unknownAttributes);
    if (result.unknownBrand !== undefined) report.unknownBrand(catalog, item.sku, result.unknownBrand);
    if (result.unsupportedModel3dUrl !== undefined) report.unsupportedModel(catalog, item.sku, result.unsupportedModel3dUrl);
    if (error !== null) report.fail(catalog, item.sku, error, details, errorText);
    else if (result.created) report.created++;
    else report.updated++;
  }

  async #archive(id: string) {
    try {
      await this.#client.advertisement.deleteAd({ path: { id } });
    } catch (failure) {
      if (!(failure instanceof ApiError) || failure.status !== NOT_FOUND) throw failure;
    }
  }

  async #failed(
    catalog: string,
    item: Item,
    known: Map<string, ItemState>,
    report: SyncReport,
    failure: ItemFailure,
  ) {
    const state = known.get(item.key);
    const details = Object.keys(failure.details).length > 0 ? failure.details : null;
    await this.#save(catalog, known, {
      key: item.key,
      sku: item.sku,
      advertisementId: state?.advertisementId ?? null,
      fingerprint: state?.fingerprint ?? null,
      error: failure.error,
      errorDetails: details,
      syncedAt: state?.syncedAt ?? null,
      errorText: failure.text,
      remarks: state?.remarks ?? null,
    });
    report.fail(catalog, item.sku, failure.error, details, failure.text);
  }

  async #save(catalog: string, known: Map<string, ItemState>, state: ItemState) {
    await this.#store.save(catalog, state);
    known.set(state.key, state);
  }
}
