import type { PackageGitSourceDto } from './api/types.gen.ts';

export interface SyncFailure {
  readonly catalog: string;
  readonly sku: string;
  readonly error: string;
  readonly details: Record<string, unknown>;
  readonly text: string | null;
}

export interface SyncGitSource {
  readonly catalog: string;
  readonly sku: string;
  readonly source: PackageGitSourceDto;
}

export interface SyncUnknownAttributes {
  readonly catalog: string;
  readonly sku: string;
  readonly attributes: readonly string[];
}

export interface SyncUnknownBrand {
  readonly catalog: string;
  readonly sku: string;
  readonly brand: string;
}

export interface SyncUnsupportedModel {
  readonly catalog: string;
  readonly sku: string;
  readonly url: string;
}

export class SyncReport {
  created = 0;
  updated = 0;
  skipped = 0;
  archived = 0;
  readonly failures: SyncFailure[] = [];
  readonly gitSources: SyncGitSource[] = [];
  readonly unknownAttributes: SyncUnknownAttributes[] = [];
  readonly unknownBrands: SyncUnknownBrand[] = [];
  readonly unsupportedModels: SyncUnsupportedModel[] = [];

  fail(
    catalog: string,
    sku: string,
    error: string,
    details: Record<string, unknown> | null,
    text: string | null = null,
  ): void {
    this.failures.push({ catalog, sku, error, details: details ?? {}, text });
  }

  gitSource(catalog: string, sku: string, source: PackageGitSourceDto): void {
    this.gitSources.push({ catalog, sku, source });
  }

  unknown(catalog: string, sku: string, attributes: readonly string[]): void {
    this.unknownAttributes.push({ catalog, sku, attributes });
  }

  unknownBrand(catalog: string, sku: string, brand: string): void {
    this.unknownBrands.push({ catalog, sku, brand });
  }

  unsupportedModel(catalog: string, sku: string, url: string): void {
    this.unsupportedModels.push({ catalog, sku, url });
  }
}
