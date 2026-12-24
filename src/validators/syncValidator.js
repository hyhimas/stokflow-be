const { z } = require('zod');

const syncPushSchema = z.object({
  business: z.object({ name: z.string().min(2).max(150).optional(), business_type: z.string().max(100).nullable().optional(), address: z.string().max(500).nullable().optional(), logo_url: z.string().max(2000).nullable().optional() }).optional(),
  staff: z.array(z.object({ id: z.string().uuid(), name: z.string().min(2).max(100), email: z.string().email().optional().nullable(), phone: z.string().min(8).max(20).optional().nullable(), password: z.string().min(8).max(100).optional(), status: z.enum(['ACTIVE', 'INACTIVE']).optional(), can_view_cost_price: z.boolean().optional() })).default([]),
  categories: z.array(z.object({ id: z.string().uuid(), name: z.string().min(1).max(255), deleted_at: z.string().optional().nullable() })).default([]),
  suppliers: z.array(z.object({ id: z.string().uuid(), name: z.string().min(1).max(255), phone: z.string().optional().nullable(), email: z.string().optional().nullable(), address: z.string().optional().nullable(), deleted_at: z.string().optional().nullable() })).default([]),
  purchase_orders: z.array(z.object({ id: z.string().uuid(), supplier_id: z.string().uuid().optional().nullable(), status: z.string().max(40).default('DRAFT'), total: z.coerce.number().min(0).default(0), ordered_at: z.string().optional().nullable(), received_at: z.string().optional().nullable(), notes: z.string().optional().nullable(), deleted_at: z.string().optional().nullable() })).default([]),
  batches: z.array(z.object({ id: z.string().uuid(), product_id: z.string().uuid(), batch_number: z.string().optional().nullable(), quantity: z.coerce.number().int().min(0).default(0), expires_at: z.string().optional().nullable(), deleted_at: z.string().optional().nullable() })).default([]),
  audit_logs: z.array(z.object({ id: z.string().uuid(), action: z.string().min(1).max(100), entity: z.string().min(1).max(100), entity_id: z.string().uuid().optional().nullable(), details: z.record(z.any()).optional().nullable(), occurred_at: z.string().optional() })).default([]),
  products: z
    .array(
      z.object({
        id: z.string().uuid('Format ID produk harus berupa UUID v4'),
        sku_barcode: z.string().max(100).optional().nullable(),
        category_id: z.string().uuid().optional().nullable(),
        min_stock: z.coerce.number().int().min(0).optional(),
        name: z.string().min(1, 'Nama produk wajib diisi').max(255),
        unit: z.string().min(1).optional(),
        cost_price: z.coerce.number().min(0).optional(),
        selling_price: z.coerce.number().min(0).optional(),
        current_stock: z.coerce.number().int().min(0).optional(),
        status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
      })
    )
    .default([]),
  transactions: z
    .array(
      z.object({
        id: z.string().uuid('Format ID transaksi harus berupa UUID v4'),
        transaction_number: z.string().optional(),
        type: z.enum(['STOCK_IN', 'STOCK_OUT']),
        notes: z.string().max(1000).optional().nullable(),
        transaction_at: z
          .string()
          .refine((val) => !isNaN(Date.parse(val)), { message: 'Format tanggal transaction_at tidak valid' })
          .optional(),
        items: z
          .array(
            z.object({
              id: z.string().uuid().optional(),
              product_id: z.string().uuid('Format product_id harus berupa UUID v4'),
              quantity: z.coerce.number().int().min(1),
              unit_cost_snapshot: z.coerce.number().min(0).optional(),
            })
          )
          .min(1, 'Transaksi minimal harus memiliki 1 item barang'),
      })
    )
    .default([]),
});

const syncPullQuerySchema = z.object({
  last_synced_at: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), { message: 'Format last_synced_at tidak valid' })
    .optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

module.exports = {
  syncPushSchema,
  syncPullQuerySchema,
};
