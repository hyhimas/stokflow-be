const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateJWT } = require('../middlewares/auth');
const { validateBody } = require('../middlewares/validate');
const { loginLimiter, registerLimiter } = require('../middlewares/rateLimiter');
const { registerSchema, loginSchema, otpSendSchema, otpVerifySchema, resetPasswordSchema } = require('../validators/authValidator');
const { z } = require('zod');

router.post('/register', registerLimiter, validateBody(registerSchema), authController.register);
router.post('/login', loginLimiter, validateBody(loginSchema), authController.login);
router.post('/otp/send', loginLimiter, validateBody(otpSendSchema), authController.issueOtp);
router.post('/otp/verify', loginLimiter, validateBody(otpVerifySchema), authController.verifyOtp);
router.post('/reset-password', loginLimiter, validateBody(resetPasswordSchema), authController.resetPassword);
router.get('/me', authenticateJWT, authController.getMe);
router.post('/logout', authenticateJWT, authController.logout);
router.post('/change-password', authenticateJWT, validateBody(z.object({ current_password: z.string().min(1), new_password: z.string().min(8).max(100) })), authController.changePassword);
router.delete('/account', authenticateJWT, validateBody(z.object({ password: z.string().min(1) })), authController.deleteAccount);

module.exports = router;
