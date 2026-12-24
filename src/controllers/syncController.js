const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const prisma = require('../config/prisma');
const { serializeProduct, serializeTransaction } = require('../utils/serializers');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decodeSyncCursor = (cursorStr) => {
  if (!cursorStr) {
    return { p: null, t: null, pDone: false, tDone: false };
  }

  try {
    const raw = Buffer.from(cursorStr, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('Invalid cursor object');
    }

    const p = parsed.p ?? null;
    const t = parsed.t ?? null;
    if (p !== null && (typeof p !== 'string' || !UUID_REGEX.test(p))) {
      throw new Error('Invalid product cursor');
    }
    if (t !== null && (typeof t !== 'string' || !UUID_REGEX.test(t))) {
      throw new Error('Invalid transaction cursor');
    }

    return {
      p,
      t,
      pDone: Boolean(parsed.pDone),
      tDone: Boolean(parsed.tDone),
    };
  } catch {
    const err = new Error('Format parameter cursor tidak valid.');
    err.statusCode = 400;
    err.errors = ['Invalid sync cursor'];
    throw err;
  }
};

const encodeSyncCursor = ({ p, t, pDone, tDone }) => {
  return Buffer.from(JSON.stringify({ p, t, pDone, tDone }), 'utf8').toString('base64url');
};

const sanitizeSyncErrorReason = (err) => {
  if (!err) return 'Gagal memproses item.';
  if (err.code === 'P2002') return 'Data duplikat (konflik unique constraint).';
  if (err.code === 'P2003') return 'Referensi data terkait tidak ditemukan.';
  if (err.code === 'P2025') return 'Data tidak ditemukan.';
  if (typeof err.name === 'string' && err.name.startsWith('Prisma')) {
    return 'Format data tidak valid untuk disimpan ke database.';
  }
  return err.message || 'Gagal memproses item.';
};

const pullSync = async (req, res, next) => {
  try {
    const businessId = req.user.businessId;
    const { last_synced_at, cursor, limit } = req.validatedQuery;

    const decodedCursor = decodeSyncCursor(cursor);
    const serverTime = new Date().toISOString();

    const productWhere = { businessId };
    const transactionWhere = { businessId };

    if (last_synced_at) {
      const sinceDate = new Date(last_synced_at);
      productWhere.updatedAt = { gte: sinceDate };
      transactionWhere.createdAt = { gte: sinceDate };
    }

    const [rawProducts, rawTransactions, categories, suppliers, purchaseOrders, batches, auditLogs, business, staff] = await Promise.all([
      decodedCursor.pDone
        ? Promise.resolve([])
        : prisma.product.findMany({
            where: productWhere,
            orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
            take: limit + 1,
            ...(decodedCursor.p ? { cursor: { id: decodedCursor.p }, skip: 1 } : {}),
          }),
      decodedCursor.tDone
        ? Promise.resolve([])
        : prisma.stockTransaction.findMany({
            where: transactionWhere,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: limit + 1,
            ...(decodedCursor.t ? { cursor: { id: decodedCursor.t }, skip: 1 } : {}),
            include: {
              creator: {
                select: { id: true, name: true, email: true },
              },
              business: {
                select: { id: true, code: true, name: true },
              },
              items: {
                include: {
                  product: {
                    select: { id: true, name: true, skuBarcode: true, unit: true },
                  },
                },
              },
            },
          }),
      prisma.category.findMany({ where: { businessId, ...(last_synced_at ? { updatedAt: { gte: new Date(last_synced_at) } } : {}) } }),
      prisma.supplier.findMany({ where: { businessId, ...(last_synced_at ? { updatedAt: { gte: new Date(last_synced_at) } } : {}) } }),
      prisma.purchaseOrder.findMany({ where: { businessId, ...(last_synced_at ? { updatedAt: { gte: new Date(last_synced_at) } } : {}) } }),
      prisma.productBatch.findMany({ where: { businessId, ...(last_synced_at ? { updatedAt: { gte: new Date(last_synced_at) } } : {}) } }),
      prisma.auditLog.findMany({ where: { businessId, ...(last_synced_at ? { occurredAt: { gte: new Date(last_synced_at) } } : {}) } }),
      prisma.business.findUnique({ where: { id: businessId } }),
      prisma.user.findMany({ where: { businessId, role: 'STAFF', ...(last_synced_at ? { updatedAt: { gte: new Date(last_synced_at) } } : {}) }, select: { id: true, name: true, email: true, phone: true, role: true, status: true, canViewCostPrice: true, createdAt: true, updatedAt: true } }),
    ]);

    const pHasMore = rawProducts.length > limit;
    const productsSlice = pHasMore ? rawProducts.slice(0, limit) : rawProducts;
    const nextPCursor = pHasMore ? productsSlice[productsSlice.length - 1].id : null;

    const tHasMore = rawTransactions.length > limit;
    const transactionsSlice = tHasMore ? rawTransactions.slice(0, limit) : rawTransactions;
    const nextTCursor = tHasMore ? transactionsSlice[transactionsSlice.length - 1].id : null;

    const hasMore = pHasMore || tHasMore;
    const nextCursor = hasMore
      ? encodeSyncCursor({
          p: nextPCursor,
          t: nextTCursor,
          pDone: !pHasMore,
          tDone: !tHasMore,
        })
      : null;

    return res.status(200).json({
      success: true,
      data: {
        server_time: serverTime,
        business: business ? { id: business.id, code: business.code, name: business.name, business_type: business.businessType, address: business.address, logo_url: business.logoUrl, updated_at: business.updatedAt } : null,
        staff: staff.map((x) => ({ id: x.id, name: x.name, email: x.email, phone: x.phone, role: x.role, status: x.status, can_view_cost_price: x.canViewCostPrice, created_at: x.createdAt, updated_at: x.updatedAt })),
        products: productsSlice.map(serializeProduct),
        categories: categories.map((x) => ({ id: x.id, name: x.name, deleted_at: x.deletedAt, updated_at: x.updatedAt })),
        suppliers: suppliers.map((x) => ({ id: x.id, name: x.name, phone: x.phone, email: x.email, address: x.address, deleted_at: x.deletedAt, updated_at: x.updatedAt })),
        purchase_orders: purchaseOrders.map((x) => ({ id: x.id, supplier_id: x.supplierId, status: x.status, total: Number(x.total), ordered_at: x.orderedAt, received_at: x.receivedAt, notes: x.notes, deleted_at: x.deletedAt, updated_at: x.updatedAt })),
        batches: batches.map((x) => ({ id: x.id, product_id: x.productId, batch_number: x.batchNumber, quantity: x.quantity, expires_at: x.expiresAt, deleted_at: x.deletedAt, updated_at: x.updatedAt })),
        audit_logs: auditLogs.map((x) => ({ id: x.id, user_id: x.userId, action: x.action, entity: x.entity, entity_id: x.entityId, details: x.details, occurred_at: x.occurredAt })),
        transactions: transactionsSlice.map(serializeTransaction),
        cursor: nextCursor,
        has_more: hasMore,
      },
    });
  } catch (error) {
    next(error);
  }
};

const pushSync = async (req, res, next) => {
  try {
    const businessId = req.user.businessId;
    const userId = req.user.id;
    const { products = [], transactions = [], categories = [], suppliers = [], purchase_orders: purchaseOrders = [], batches = [], audit_logs: auditLogs = [], business: businessProfile, staff = [] } = req.body;

    const syncedProductIds = [];
    const syncedTransactionIds = [];
    const failedItems = [];
    const syncedItems = {};

    if (businessProfile || staff.length) {
      if (req.user.role !== 'OWNER') {
        if (businessProfile) failedItems.push({ entity: 'business', reason: 'Hanya OWNER yang boleh mengubah profil toko.' });
        for (const person of staff) failedItems.push({ id: person.id, entity: 'staff', reason: 'Hanya OWNER yang boleh mengelola staf.' });
      } else {
        if (businessProfile) {
          try {
            await prisma.business.update({ where: { id: businessId }, data: { ...(businessProfile.name !== undefined ? { name: businessProfile.name } : {}), ...(businessProfile.business_type !== undefined ? { businessType: businessProfile.business_type } : {}), ...(businessProfile.address !== undefined ? { address: businessProfile.address } : {}), ...(businessProfile.logo_url !== undefined ? { logoUrl: businessProfile.logo_url } : {}) } });
            syncedItems.business = businessId;
          } catch (err) { failedItems.push({ id: businessId, entity: 'business', reason: sanitizeSyncErrorReason(err) }); }
        }
        syncedItems.staff = [];
        for (const person of staff) {
          try {
            const existing = await prisma.user.findUnique({ where: { id: person.id } });
            if (existing && existing.businessId !== businessId) throw new Error('ID staf konflik dengan bisnis lain.');
            if (existing && existing.role !== 'STAFF') throw new Error('Role pemilik tidak dapat diubah sebagai staf.');
            const data = { name: person.name, email: person.email?.toLowerCase() ?? null, phone: person.phone ?? null, status: person.status ?? 'ACTIVE', canViewCostPrice: person.can_view_cost_price ?? false, ...(person.password ? { passwordHash: await bcrypt.hash(person.password, 10), tokenVersion: { increment: 1 } } : {}) };
            if (!existing && !person.password) throw new Error('Password wajib untuk membuat akun staf.');
            await prisma.user.upsert({ where: { id: person.id }, create: { id: person.id, businessId, role: 'STAFF', passwordHash: await bcrypt.hash(person.password, 10), ...data }, update: data });
            syncedItems.staff.push(person.id);
          } catch (err) { failedItems.push({ id: person.id, entity: 'staff', reason: sanitizeSyncErrorReason(err) }); }
        }
      }
    }

    const syncSimple = async (entity, rows, model, transform) => {
      syncedItems[entity] = [];
      for (const row of rows) {
        try {
          const data = transform(row);
          const existing = await prisma[model].findUnique({ where: { id: row.id }, select: { businessId: true } });
          if (existing && existing.businessId !== businessId) throw new Error('ID konflik dengan bisnis lain.');
          await prisma[model].upsert({ where: { id: row.id }, create: { id: row.id, businessId, ...data }, update: data });
          syncedItems[entity].push(row.id);
        } catch (err) {
          failedItems.push({ id: row.id, entity, reason: sanitizeSyncErrorReason(err) });
        }
      }
    };
    await syncSimple('category', categories, 'category', (x) => ({ name: x.name.trim(), deletedAt: x.deleted_at ? new Date(x.deleted_at) : null }));
    await syncSimple('supplier', suppliers, 'supplier', (x) => ({ name: x.name.trim(), phone: x.phone ?? null, email: x.email ?? null, address: x.address ?? null, deletedAt: x.deleted_at ? new Date(x.deleted_at) : null }));
    await syncSimple('purchase_order', purchaseOrders, 'purchaseOrder', (x) => ({ supplierId: x.supplier_id ?? null, status: x.status, total: x.total, orderedAt: x.ordered_at ? new Date(x.ordered_at) : null, receivedAt: x.received_at ? new Date(x.received_at) : null, notes: x.notes ?? null, deletedAt: x.deleted_at ? new Date(x.deleted_at) : null }));
    await syncSimple('batch', batches, 'productBatch', (x) => ({ productId: x.product_id, batchNumber: x.batch_number ?? null, quantity: x.quantity, expiresAt: x.expires_at ? new Date(x.expires_at) : null, deletedAt: x.deleted_at ? new Date(x.deleted_at) : null }));
    await syncSimple('audit_log', auditLogs, 'auditLog', (x) => ({ userId: userId, action: x.action, entity: x.entity, entityId: x.entity_id ?? null, details: x.details ?? undefined, occurredAt: x.occurred_at ? new Date(x.occurred_at) : new Date() }));

    // 1. Proses Sinkronisasi Produk (Idempotent Upsert — JANGAN sentuh currentStock saat update)
    for (const prod of products) {
      try {
        const cleanBarcode =
          prod.sku_barcode !== undefined
            ? prod.sku_barcode && prod.sku_barcode.trim() !== ''
              ? prod.sku_barcode.trim()
              : null
            : undefined;

        // Pastikan ID produk tidak dimiliki oleh bisnis lain
        const existingById = await prisma.product.findUnique({
          where: { id: prod.id },
          select: { id: true, businessId: true },
        });

        if (existingById && existingById.businessId !== businessId) {
          failedItems.push({
            id: prod.id,
            entity: 'product',
            name: prod.name,
            reason: 'Produk tidak ditemukan pada bisnis Anda.',
          });
          continue;
        }

        // Cek duplikasi barcode terhadap produk lain yang aktif
        if (cleanBarcode) {
          const duplicate = await prisma.product.findFirst({
            where: {
              businessId,
              skuBarcode: cleanBarcode,
              status: 'ACTIVE',
              NOT: { id: prod.id },
            },
          });

          if (duplicate) {
            failedItems.push({
              id: prod.id,
              entity: 'product',
              name: prod.name,
              reason: `Barcode '${cleanBarcode}' sudah digunakan oleh produk aktif '${duplicate.name}'`,
            });
            continue;
          }
        }

        // Build update payload tanpa pernah menyentuh currentStock
        // (stok hanya boleh berubah lewat transaksi STOCK_IN / STOCK_OUT)
        const updateData = {
          name: prod.name.trim(),
        };
        if (cleanBarcode !== undefined) updateData.skuBarcode = cleanBarcode;
        if (prod.unit !== undefined) updateData.unit = prod.unit.trim();
        if (prod.cost_price !== undefined) updateData.costPrice = prod.cost_price;
        if (prod.selling_price !== undefined) updateData.sellingPrice = prod.selling_price;
        if (prod.status !== undefined) updateData.status = prod.status;
        if (prod.category_id !== undefined) updateData.categoryId = prod.category_id;
        if (prod.min_stock !== undefined) updateData.minStock = prod.min_stock;

        await prisma.product.upsert({
          where: { id: prod.id },
          create: {
            id: prod.id,
            businessId,
            skuBarcode: cleanBarcode !== undefined ? cleanBarcode : null,
            name: prod.name.trim(),
            unit: prod.unit ? prod.unit.trim() : 'pcs',
            costPrice: prod.cost_price ?? 0,
            sellingPrice: prod.selling_price ?? 0,
            currentStock: prod.current_stock ?? 0,
            categoryId: prod.category_id ?? null,
            minStock: prod.min_stock ?? 0,
            status: prod.status || 'ACTIVE',
          },
          update: updateData,
        });

        syncedProductIds.push(prod.id);
      } catch (err) {
        failedItems.push({
          id: prod.id,
          entity: 'product',
          name: prod.name,
          reason: sanitizeSyncErrorReason(err),
        });
      }
    }

    // 2. Proses Sinkronisasi Transaksi (Idempotent & Atomic per transaksi)
    for (const txData of transactions) {
      try {
        // Cek apakah transaksi sudah pernah tersimpan (idempotent key via UUID)
        const existingTx = await prisma.stockTransaction.findUnique({
          where: { id: txData.id },
          select: { id: true, businessId: true },
        });

        if (existingTx) {
          if (existingTx.businessId !== businessId) {
            failedItems.push({
              id: txData.id,
              entity: 'transaction',
              reason: 'ID transaksi konflik dengan bisnis lain.',
            });
            continue;
          }
          syncedTransactionIds.push(txData.id);
          continue;
        }

        // Jalankan transaksi atomik untuk tiap transaksi
        await prisma.$transaction(async (tx) => {
          const business = await tx.business.findUnique({
            where: { id: businessId },
            select: { code: true },
          });

          const currentYear = new Date().getFullYear();
          let txNumber = txData.transaction_number;
          if (!txNumber) {
            const count = await tx.stockTransaction.count({
              where: {
                businessId,
                createdAt: {
                  gte: new Date(currentYear, 0, 1),
                  lte: new Date(currentYear, 11, 31, 23, 59, 59, 999),
                },
              },
            });
            txNumber = `${business.code}-${currentYear}-${String(count + 1).padStart(6, '0')}`;
          }

          // Validasi produk
          const productIds = [...new Set(txData.items.map((i) => i.product_id))];
          const prods = await tx.product.findMany({
            where: {
              id: { in: productIds },
              businessId,
            },
          });

          if (prods.length !== productIds.length) {
            throw new Error('Satu atau lebih produk dalam transaksi tidak ditemukan di server.');
          }

          const prodMap = new Map(prods.map((p) => [p.id, p]));

          // Validasi anti-stok minus jika STOCK_OUT (akumulasi per product_id)
          if (txData.type === 'STOCK_OUT') {
            const requestedByProduct = new Map();
            for (const item of txData.items) {
              requestedByProduct.set(
                item.product_id,
                (requestedByProduct.get(item.product_id) || 0) + item.quantity
              );
            }

            for (const [prodId, totalRequested] of requestedByProduct.entries()) {
              const p = prodMap.get(prodId);
              if (p.currentStock < totalRequested) {
                throw new Error(
                  `Stok tidak mencukupi untuk '${p.name}'. Stok tersedia: ${p.currentStock} ${p.unit}, diminta keluar: ${totalRequested} ${p.unit}.`
                );
              }
            }
          }

          // Buat record transaksi
          const createdTx = await tx.stockTransaction.create({
            data: {
              id: txData.id,
              businessId,
              transactionNumber: txNumber,
              type: txData.type,
              notes: txData.notes || null,
              createdBy: userId,
              transactionAt: txData.transaction_at ? new Date(txData.transaction_at) : new Date(),
            },
          });

          // Buat items dan update stok
          for (const item of txData.items) {
            const p = prodMap.get(item.product_id);
            const itemId = item.id || uuidv4();

            await tx.stockTransactionItem.create({
              data: {
                id: itemId,
                businessId,
                transactionId: createdTx.id,
                productId: p.id,
                quantity: item.quantity,
                unitCostSnapshot: item.unit_cost_snapshot ?? p.costPrice,
                createdAt: createdTx.transactionAt,
              },
            });

            const delta = txData.type === 'STOCK_IN' ? item.quantity : -item.quantity;
            await tx.product.update({
              where: { id: p.id },
              data: {
                currentStock: {
                  increment: delta,
                },
              },
            });
          }
        });

        syncedTransactionIds.push(txData.id);
      } catch (err) {
        failedItems.push({
          id: txData.id,
          entity: 'transaction',
          reason: sanitizeSyncErrorReason(err),
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: `Sinkronisasi selesai: ${syncedProductIds.length} produk dan ${syncedTransactionIds.length} transaksi berhasil disinkronkan.`,
      data: {
        synced_product_ids: syncedProductIds,
        synced_transaction_ids: syncedTransactionIds,
        synced_items: syncedItems,
        failed_items: failedItems,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  pullSync,
  pushSync,
};
