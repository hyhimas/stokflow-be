const express = require('express');
const router = express.Router();
const productController = require('../controllers/productController');
const { authenticateJWT, authorizeRoles } = require('../middlewares/auth');
const { validateBody, validateQuery, validateParams } = require('../middlewares/validate');
const { uuidParamSchema } = require('../validators/commonValidator');
const {
  createProductSchema,
  updateProductSchema,
  getProductsQuerySchema,
} = require('../validators/productValidator');

router.get(
  '/',
  authenticateJWT,
  validateQuery(getProductsQuerySchema),
  productController.getProducts
);

router.get(
  '/:id',
  authenticateJWT,
  validateParams(uuidParamSchema),
  productController.getProductById
);

router.post(
  '/',
  authenticateJWT,
  authorizeRoles('OWNER'),
  validateBody(createProductSchema),
  productController.createProduct
);

router.put(
  '/:id',
  authenticateJWT,
  authorizeRoles('OWNER'),
  validateParams(uuidParamSchema),
  validateBody(updateProductSchema),
  productController.updateProduct
);

router.patch(
  '/:id/archive',
  authenticateJWT,
  authorizeRoles('OWNER'),
  validateParams(uuidParamSchema),
  productController.archiveProduct
);

module.exports = router;
