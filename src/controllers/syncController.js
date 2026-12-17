const { v4: uuidv4 } = require('uuid');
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

    const [rawProducts, rawTransactions] = await Promise.all([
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
        products: productsSlice.map(serializeProduct),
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
    const { products = [], transactions = [] } = req.body;

    const syncedProductIds = [];
    const syncedTransactionIds = [];
    const failedItems = [];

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
                unitCostSnapshot: p.costPrice,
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
