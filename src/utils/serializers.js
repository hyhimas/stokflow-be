/**
 * DTO Serializers untuk memastikan seluruh respons API konsisten
 * menggunakan snake_case dan tipe number untuk nilai Decimal.
 */

const serializeBusiness = (business) => {
  if (!business) return null;

  return {
    id: business.id,
    code: business.code,
    name: business.name,
    business_type: business.businessType ?? null,
    address: business.address ?? null,
    ...(business.status !== undefined ? { status: business.status } : {}),
    ...(business.createdAt !== undefined ? { created_at: business.createdAt } : {}),
    ...(business.updatedAt !== undefined ? { updated_at: business.updatedAt } : {}),
  };
};

const serializeUser = (user) => {
  if (!user) return null;

  return {
    id: user.id,
    ...(user.businessId !== undefined ? { business_id: user.businessId } : {}),
    name: user.name,
    email: user.email ?? null,
    phone: user.phone ?? null,
    ...(user.role !== undefined ? { role: user.role } : {}),
    ...(user.status !== undefined ? { status: user.status } : {}),
    ...(user.lastLoginAt !== undefined ? { last_login_at: user.lastLoginAt } : {}),
    ...(user.createdAt !== undefined ? { created_at: user.createdAt } : {}),
    ...(user.updatedAt !== undefined ? { updated_at: user.updatedAt } : {}),
  };
};

const serializeProduct = (product) => {
  if (!product) return null;

  return {
    id: product.id,
    business_id: product.businessId,
    sku_barcode: product.skuBarcode ?? null,
    name: product.name,
    unit: product.unit,
    cost_price: Number(product.costPrice),
    selling_price: Number(product.sellingPrice),
    current_stock: product.currentStock,
    status: product.status,
    created_at: product.createdAt,
    updated_at: product.updatedAt,
  };
};

const serializeTransactionItem = (item) => {
  if (!item) return null;

  return {
    id: item.id,
    business_id: item.businessId,
    transaction_id: item.transactionId,
    product_id: item.productId,
    quantity: item.quantity,
    unit_cost_snapshot: Number(item.unitCostSnapshot),
    created_at: item.createdAt,
    ...(item.product
      ? {
          product: {
            id: item.product.id,
            name: item.product.name,
            sku_barcode: item.product.skuBarcode ?? null,
            unit: item.product.unit,
            ...(item.product.costPrice !== undefined ? { cost_price: Number(item.product.costPrice) } : {}),
            ...(item.product.sellingPrice !== undefined ? { selling_price: Number(item.product.sellingPrice) } : {}),
            ...(item.product.currentStock !== undefined ? { current_stock: item.product.currentStock } : {}),
          },
        }
      : {}),
  };
};

const serializeTransaction = (transaction) => {
  if (!transaction) return null;

  return {
    id: transaction.id,
    business_id: transaction.businessId,
    transaction_number: transaction.transactionNumber,
    type: transaction.type,
    notes: transaction.notes ?? null,
    created_by: transaction.createdBy,
    transaction_at: transaction.transactionAt,
    created_at: transaction.createdAt,
    ...(transaction.creator ? { creator: serializeUser(transaction.creator) } : {}),
    ...(transaction.business ? { business: serializeBusiness(transaction.business) } : {}),
    ...(transaction.items ? { items: transaction.items.map(serializeTransactionItem) } : {}),
  };
};

module.exports = {
  serializeBusiness,
  serializeUser,
  serializeProduct,
  serializeTransactionItem,
  serializeTransaction,
};
