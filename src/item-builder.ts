import { createHash } from 'node:crypto';
import type {
  Model3dOrientationDto,
  ParcelDto,
  SellerCatalogItemDto,
  SellerProductCardDto,
} from './api/types.gen.ts';
import {
  ItemFailure,
  type CatalogMapping,
  type Item,
  type ItemRecord,
  type ParcelMapping,
  type ProductCardMapping,
} from './catalog.ts';

const URL_PATTERN = /^https?:\/\//;

const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;

const NUMERIC_FIELDS = new Set(['price', 'quantity', 'updateMonths']);

const ORIENTATION_AXES = ['rollDeg', 'pitchDeg', 'yawDeg'] as const;

const PARCEL_SIZES = [
  ['weightGrams', 'weight'],
  ['lengthCm', 'length'],
  ['widthCm', 'width'],
  ['heightCm', 'height'],
] as const;

const PARCEL_PRECISION = 6;

const TNVED_DIGITS = 10;

const YES = 'да';

const NO = 'нет';

const URL_REQUIRED = 'URL_REQUIRED';

export class ItemBuilder {
  build(record: ItemRecord, mapping: CatalogMapping): Item {
    const read = new Date();
    const key = record.key();
    const payload: Record<string, unknown> = {};
    for (const [field, path] of Object.entries(mapping.fields ?? {})) {
      const value = fieldValue(field, record.value(path));
      if (value !== undefined) payload[field] = value;
    }
    const sku = String(payload['sku'] ?? '');
    try {
      return item(record, mapping, key, sku, payload, read);
    } catch (failure) {
      if (!(failure instanceof ItemFailure)) throw failure;
      return { key, sku, payload: payload as SellerCatalogItemDto, fingerprint: '', failure };
    }
  }
}

function item(
  record: ItemRecord,
  mapping: CatalogMapping,
  key: string,
  sku: string,
  payload: Record<string, unknown>,
  read: Date,
): Item {
  const categoryId = text(valueAt(record, mapping.category));
  if (categoryId !== undefined) payload['categoryId'] = categoryId;
  const shopCategoryPath = levels(valueAt(record, mapping.shopCategory));
  if (shopCategoryPath.length > 0) payload['shopCategoryPath'] = shopCategoryPath;

  const attributes: Record<string, string> = {};
  for (const [name, path] of Object.entries(mapping.attributes ?? {})) {
    const value = text(record.value(path));
    if (value !== undefined) attributes[name] = value;
  }
  if (Object.keys(attributes).length > 0) payload['attributes'] = attributes;

  const variants = (mapping.variants ?? []).flatMap((variant) => {
    const price = fieldValue('price', valueAt(record, variant.price));
    if (price === undefined) return [];
    const quantity = fieldValue('quantity', valueAt(record, variant.quantity));
    const stockTracked = fieldValue('stockTracked', valueAt(record, variant.stockTracked));
    const fileUrls = media(record, variant.files);
    const updateMonths = fieldValue('updateMonths', valueAt(record, variant.updateMonths));
    const imageUrl = media(record, variant.image)[0];
    return [
      {
        name: variant.name,
        price,
        ...(quantity === undefined ? {} : { quantity }),
        ...(stockTracked === undefined ? {} : { stockTracked }),
        ...(variant.attributes === undefined ? {} : { attributes: variant.attributes }),
        includes3dModel: variant.includes3dModel ?? false,
        ...(fileUrls.length > 0 ? { fileUrls } : {}),
        ...(updateMonths === undefined ? {} : { updateMonths }),
        ...(imageUrl === undefined ? {} : { imageUrl }),
      },
    ];
  });

  const roles = mapping.images ?? {};
  const cover = media(record, roles.cover).slice(0, 1);
  const second = media(record, roles.second)[0];
  const images = [
    ...new Set([
      ...cover,
      ...media(record, roles.gallery),
      ...(second === undefined ? [] : [second]),
      ...variants.flatMap((variant) => (variant.imageUrl === undefined ? [] : [variant.imageUrl])),
    ]),
  ];
  if (images.length > 0) payload['imageUrls'] = images;
  if (second !== undefined) payload['secondImageUrl'] = second;

  const model3dUrl = text(valueAt(record, mapping.model3d?.url));
  if (model3dUrl !== undefined) {
    payload['model3dUrl'] = model3dUrl;
    const orientation = orientationOf(valueAt(record, mapping.model3d?.orientation));
    if (orientation !== undefined) payload['model3dOrientation'] = orientation;
  }

  const parcel = mapping.parcel === undefined ? undefined : parcelOf(record, mapping.parcel);
  if (parcel !== undefined) payload['parcel'] = parcel;

  const productCard = mapping.productCard === undefined ? undefined : productCardOf(record, mapping.productCard);
  if (productCard !== undefined) payload['productCard'] = productCard;

  const manager = text(valueAt(record, mapping.package?.manager));
  const packageName = text(valueAt(record, mapping.package?.name));
  if (manager !== undefined || packageName !== undefined) {
    payload['repositoryPackage'] = {
      ...(manager === undefined ? {} : { manager }),
      ...(packageName === undefined ? {} : { name: packageName }),
    };
  }
  const repositoryUrl = text(valueAt(record, mapping.package?.git));
  if (repositoryUrl !== undefined) payload['packageGitSource'] = { repositoryUrl };

  if (mapping.variants !== undefined) payload['variants'] = variants;

  const { quantityAt, ...content } = payload;
  const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  // OTO-CLI-0172
  if ([content, ...variants].some((holder) => 'quantity' in holder || 'stockTracked' in holder)) {
    content['quantityAt'] = quantityAt ?? read.toISOString();
  }
  return { key, sku, payload: content as SellerCatalogItemDto, fingerprint };
}

function valueAt(record: ItemRecord, path: string | undefined): unknown {
  return path === undefined ? undefined : record.value(path);
}

function media(record: ItemRecord, path: string | undefined): string[] {
  if (path === undefined) return [];
  const value = record.value(path);
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((entry) => {
    if (entry === null || entry === undefined || entry === '') return [];
    const url = String(entry);
    if (!URL_PATTERN.test(url)) {
      throw new ItemFailure(ItemFailure.VALIDATION_ERROR, { [path]: URL_REQUIRED });
    }
    return [url];
  });
}

function levels(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((entry) => text(entry) ?? []);
}

function fieldValue(field: string, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (value instanceof Date) return value.toISOString();
  const textValue = String(value);
  if (!NUMERIC_FIELDS.has(field)) return textValue;
  if (textValue === '') return undefined;
  return NUMBER_PATTERN.test(textValue) ? Number(textValue) : textValue;
}

function text(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return value ? YES : NO;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'object' && value.toString !== Object.prototype.toString) {
    return String(value);
  }
  return undefined;
}

function parcelOf(record: ItemRecord, mapping: ParcelMapping): ParcelDto | undefined {
  const parcel: Record<string, unknown> = {};
  for (const [field, key] of PARCEL_SIZES) {
    const size = Number(text(record.value(mapping[key])) ?? Number.NaN);
    if (!(size > 0)) return undefined;
    parcel[field] = Math.ceil(Number(size.toFixed(PARCEL_PRECISION)));
  }
  const packaging = text(valueAt(record, mapping.packaging));
  if (packaging !== undefined) parcel['packaging'] = packaging;
  return parcel as ParcelDto;
}

// OTO-CLI-0178
function productCardOf(record: ItemRecord, mapping: ProductCardMapping): SellerProductCardDto | undefined {
  const code = text(record.value(mapping.code))?.trim() ?? '';
  if (code === '') return undefined;
  const classifier =
    text(valueAt(record, mapping.classifier)) ??
    (code.replace(/\D/g, '').length === TNVED_DIGITS ? 'TNVED' : 'OKPD2');
  return { classifier: classifier as SellerProductCardDto['classifier'], code };
}

function orientationOf(value: unknown): Model3dOrientationDto | undefined {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (parsed === null || typeof parsed !== 'object') return undefined;
  const axes = parsed as Record<string, unknown>;
  const orientation: Record<string, number> = {};
  for (const axis of ORIENTATION_AXES) {
    const angle = Number(axes[axis]);
    if (axes[axis] === null || axes[axis] === '' || !Number.isFinite(angle)) return undefined;
    orientation[axis] = Math.trunc(angle);
  }
  return orientation as Model3dOrientationDto;
}
