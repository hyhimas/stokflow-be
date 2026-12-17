const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateJWT } = require('../middlewares/auth');
const { validateBody } = require('../middlewares/validate');
const { loginLimiter, registerLimiter } = require('../middlewares/rateLimiter');
const { registerSchema, loginSchema } = require('../validators/authValidator');

router.post('/register', registerLimiter, validateBody(registerSchema), authController.register);
router.post('/login', loginLimiter, validateBody(loginSchema), authController.login);
router.get('/me', authenticateJWT, authController.getMe);
router.post('/logout', authenticateJWT, authController.logout);

module.exports = router;
