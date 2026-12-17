const express = require('express');
const router = express.Router();
const transactionController = require('../controllers/transactionController');
const { authenticateJWT, authorizeRoles } = require('../middlewares/auth');
const { validateBody, validateQuery, validateParams } = require('../middlewares/validate');
const { uuidParamSchema } = require('../validators/commonValidator');
const {
  createTransactionSchema,
  getTransactionsQuerySchema,
} = require('../validators/transactionValidator');

router.get(
  '/',
  authenticateJWT,
  validateQuery(getTransactionsQuerySchema),
  transactionController.getTransactions
);

router.get(
  '/:id',
  authenticateJWT,
  validateParams(uuidParamSchema),
  transactionController.getTransactionById
);

router.post(
  '/',
  authenticateJWT,
  authorizeRoles('OWNER', 'STAFF'),
  validateBody(createTransactionSchema),
  transactionController.createTransaction
);

module.exports = router;
