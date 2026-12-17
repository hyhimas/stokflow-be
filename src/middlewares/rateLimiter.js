const { rateLimit } = require('express-rate-limit');

const createAuthRateLimiter = ({ max, message }) =>
  rateLimit({
    windowMs: 15 * 60 * 1000, // 15 menit
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      return res.status(429).json({
        success: false,
        message,
        errors: ['Too many requests. Rate limit exceeded.'],
      });
    },
  });

const loginLimiter = createAuthRateLimiter({
  max: 15,
  message: 'Terlalu banyak percobaan login. Silakan tunggu 15 menit sebelum mencoba lagi.',
});

const registerLimiter = createAuthRateLimiter({
  max: 10,
  message: 'Terlalu banyak percobaan registrasi dari IP ini. Silakan tunggu 15 menit sebelum mencoba lagi.',
});

module.exports = {
  loginLimiter,
  registerLimiter,
};
